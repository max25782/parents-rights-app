import { HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { AgentOrchestrator, type AgentEvent, type UiAction } from "../agents/agent-orchestrator";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { AuditService } from "../privacy/audit.service";
import { RetentionService } from "../privacy/retention.service";
import { RdsPrismaService } from "../rds/rds-prisma.service";

@Injectable()
export class ConversationsService {
  private readonly log = new Logger(ConversationsService.name);
  /** Один диалог обрабатывает одно сообщение за раз: иначе два быстрых сообщения затрут состояние интервью. Для нескольких инстансов нужен Redis-замок. */
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly db: RdsPrismaService,
    private readonly retention: RetentionService,
    private readonly audit: AuditService,
    private readonly orchestrator: AgentOrchestrator,
  ) {}

  async create(ownerId: string, childId?: string) {
    if (childId) {
      const child = await this.db.child.findFirst({ where: { id: childId, ownerId }, select: { id: true } });
      if (!child) throw new NotFoundException();
    }
    const { expiresAt } = await this.retention.expiryFor(ownerId);
    const opening = await this.orchestrator.openingLine(childId ?? null);
    const c = await this.db.conversation.create({ data: { ownerId, childId, expiresAt, ...(opening ? { state: opening.state as object } : {}) } });
    if (opening) await this.db.message.create({ data: { conversationId: c.id, role: "ASSISTANT", content: opening.text } });
    await this.audit.log(ownerId, "conversation.create", "Conversation", c.id);
    return this.view(c);
  }

  async list(ownerId: string) {
    const rows = await this.db.conversation.findMany({ where: { ownerId }, orderBy: { lastMessageAt: "desc" } });
    return rows.map((c) => this.view(c));
  }

  async messages(ownerId: string, id: string, langHeader?: string) {
    const conv = await this.mine(ownerId, id);
    const uiLang = langHeader?.toLowerCase().startsWith("ru") ? "ru" : langHeader ? "he" : undefined;
    if (uiLang) {
      const state = (conv.state ?? {}) as Record<string, unknown>;
      if (state.uiLang !== uiLang) await this.db.conversation.update({ where: { id }, data: { state: { ...state, uiLang } } });
    }
    return this.db.message.findMany({ where: { conversationId: id }, orderBy: { createdAt: "asc" }, select: { id: true, role: true, content: true, createdAt: true } });
  }

  /** Сообщение родителя, ответ агентов, продление срока жизни чата (30 дней считаются от последнего сообщения). */
  async send(ownerId: string, id: string, text: string, emit: (e: AgentEvent) => void = () => {}) {
    await this.mine(ownerId, id);
    await this.checkDailyLimit(ownerId);
    const prev = this.chains.get(id) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => this.sendNow(ownerId, id, text, emit));
    this.chains.set(id, run);
    try {
      return await run;
    } finally {
      if (this.chains.get(id) === run) this.chains.delete(id);
    }
  }

  private async sendNow(ownerId: string, id: string, text: string, emit: (e: AgentEvent) => void) {
    const conv = await this.mine(ownerId, id);
    const history = await this.db.message.findMany({ where: { conversationId: id }, orderBy: { createdAt: "asc" }, select: { role: true, content: true } });
    const userMsg = await this.db.message.create({ data: { conversationId: id, role: "USER", content: text } });

    let reply: { text: string; state?: Record<string, unknown>; actions?: UiAction[] };
    try {
      reply = await this.orchestrator.reply(
        { ownerId, conversationId: id, childId: conv.childId, state: conv.state as Record<string, unknown>, history, userText: text },
        emit,
      );
    } catch (e) {
      this.log.error(`оркестратор упал: ${(e as Error).message}`); // текст сообщения в лог не пишем
      reply = { text: "לא הצלחתי לענות עכשיו. ההודעה נשמרה, נסו שוב עוד מעט." };
    }
    const botMsg = await this.db.message.create({ data: { conversationId: id, role: "ASSISTANT", content: reply.text } });

    const now = new Date();
    const { expiresAt } = await this.retention.expiryFor(ownerId, now);
    await this.db.conversation.update({
      where: { id },
      data: { lastMessageAt: now, expiresAt, ...(reply.state ? { state: reply.state as object } : {}) },
    });
    return [
      { id: userMsg.id, role: userMsg.role, content: userMsg.content, createdAt: userMsg.createdAt },
      { id: botMsg.id, role: botMsg.role, content: botMsg.content, createdAt: botMsg.createdAt, ...(reply.actions?.length ? { actions: reply.actions } : {}) },
    ];
  }

  /** Бот сам заговорил о загруженном документе (его прочитали, эксперт проанализировал, рассказчик озвучил). Повторный вызов по тому же документу ничего не добавляет. */
  async announceDocument(ownerId: string, id: string, documentId: string) {
    await this.mine(ownerId, id);
    const prev = this.chains.get(id) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => this.announceNow(ownerId, id, documentId));
    this.chains.set(id, run);
    try {
      return await run;
    } finally {
      if (this.chains.get(id) === run) this.chains.delete(id);
    }
  }

  private async announceNow(ownerId: string, id: string, documentId: string) {
    const conv = await this.mine(ownerId, id);
    const history = await this.db.message.findMany({ where: { conversationId: id }, orderBy: { createdAt: "asc" }, select: { role: true, content: true } });
    let reply: { text: string; state?: Record<string, unknown>; actions?: UiAction[] } | null = null;
    try {
      reply = await this.orchestrator.announceDocument({ ownerId, conversationId: id, childId: conv.childId, state: conv.state as Record<string, unknown>, history, userText: "" }, documentId);
    } catch (e) {
      this.log.error(`анонс документа не удался: ${(e as Error).message}`);
    }
    if (!reply) return [];
    const botMsg = await this.db.message.create({ data: { conversationId: id, role: "ASSISTANT", content: reply.text } });
    const now = new Date();
    const { expiresAt } = await this.retention.expiryFor(ownerId, now);
    await this.db.conversation.update({ where: { id }, data: { lastMessageAt: now, expiresAt, ...(reply.state ? { state: reply.state as object } : {}) } });
    return [{ id: botMsg.id, role: botMsg.role, content: botMsg.content, createdAt: botMsg.createdAt }];
  }

  /** Защита бюджета: не больше DAILY_MESSAGE_LIMIT сообщений родителя за 24 часа. */
  private async checkDailyLimit(ownerId: string) {
    const used = await this.db.message.count({
      where: { role: "USER", createdAt: { gte: new Date(Date.now() - 24 * 3600 * 1000) }, conversation: { ownerId } },
    });
    if (used >= this.cfg.DAILY_MESSAGE_LIMIT) {
      throw new HttpException({ code: "DAILY_LIMIT", message: "Лимит сообщений на сегодня исчерпан, продолжим завтра." }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async remove(ownerId: string, id: string) {
    await this.mine(ownerId, id);
    await this.db.conversation.delete({ where: { id } }); // сообщения каскадом
    await this.audit.log(ownerId, "conversation.delete", "Conversation", id);
  }

  private async mine(ownerId: string, id: string) {
    const c = await this.db.conversation.findFirst({ where: { id, ownerId } });
    if (!c) throw new NotFoundException();
    return c;
  }

  private view(c: { id: string; childId: string | null; createdAt: Date; lastMessageAt: Date; expiresAt: Date | null }) {
    return { id: c.id, childId: c.childId, createdAt: c.createdAt, lastMessageAt: c.lastMessageAt, expiresAt: c.expiresAt };
  }
}
