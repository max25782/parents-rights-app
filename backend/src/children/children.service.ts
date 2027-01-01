import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { AgentOrchestrator } from "../agents/agent-orchestrator";
import { sanitizeFacts } from "../knowledge/fact-catalog";
import { AuditService } from "../privacy/audit.service";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { OBJECT_STORAGE, type ObjectStorage } from "../storage/object-storage";

export const MAX_CHILDREN = 10;

@Injectable()
export class ChildrenService {
  constructor(
    private readonly db: RdsPrismaService,
    private readonly audit: AuditService,
    private readonly orchestrator: AgentOrchestrator,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async create(ownerId: string, input: { nickname: string; birthDate: Date; facts?: Record<string, unknown> }) {
    if ((await this.db.child.count({ where: { ownerId } })) >= MAX_CHILDREN) throw new BadRequestException({ code: "TOO_MANY_CHILDREN" });
    const c = await this.db.child.create({
      data: { ownerId, nickname: input.nickname, birthDate: input.birthDate, facts: sanitizeFacts(input.facts ?? {}) as object },
    });
    await this.audit.log(ownerId, "child.create", "Child", c.id);
    return this.view(c, []);
  }

  async list(ownerId: string) {
    const rows = await this.db.child.findMany({ where: { ownerId }, orderBy: { createdAt: "asc" }, include: { diagnoses: { orderBy: { createdAt: "asc" } } } });
    return rows.map((c) => this.view(c, c.diagnoses));
  }

  async get(ownerId: string, id: string) {
    const c = await this.mine(ownerId, id);
    return this.view(c, c.diagnoses);
  }

  async update(ownerId: string, id: string, input: { nickname?: string; birthDate?: Date; facts?: Record<string, unknown>; clearFacts?: boolean; replaceFacts?: boolean }) {
    const c = await this.mine(ownerId, id);
    // clearFacts стирает сохранённые ответы (имя, дата рождения, документы и диагнозы остаются); вместе с facts: сначала стираем, затем записываем новые
    const base = input.clearFacts || input.replaceFacts ? {} : (c.facts as Record<string, unknown>);
    const facts = input.clearFacts || input.replaceFacts || input.facts ? { ...base, ...sanitizeFacts(input.facts ?? {}) } : undefined;
    const u = await this.db.child.update({
      where: { id },
      data: { ...(input.nickname ? { nickname: input.nickname } : {}), ...(input.birthDate ? { birthDate: input.birthDate } : {}), ...(facts ? { facts: facts as object } : {}) },
      include: { diagnoses: { orderBy: { createdAt: "asc" } } },
    });
    if (input.clearFacts) await this.forgetInConversations(ownerId, id);
    await this.audit.log(ownerId, input.clearFacts ? "child.facts.clear" : "child.update", "Child", id);
    return this.view(u, u.diagnoses);
  }

  /** Сбрасывает уже открытые разговоры. Иначе старая переписка продолжает цитировать стёртые ответы. */
  private async forgetInConversations(ownerId: string, childId: string) {
    const opening = await this.orchestrator.openingLine(childId);
    const conversations = await this.db.conversation.findMany({ where: { ownerId, childId }, select: { id: true } });
    for (const conversation of conversations) {
      await this.db.message.deleteMany({ where: { conversationId: conversation.id } });
      if (opening) {
        await this.db.message.create({ data: { conversationId: conversation.id, role: "ASSISTANT", content: opening.text } });
      }
      await this.db.conversation.update({
        where: { id: conversation.id },
        data: { state: (opening?.state ?? { step: "interview", facts: {}, expecting: [], asked: {}, skipped: [] }) as object },
      });
    }
  }

  /** Диагноз, названный самим родителем, считается подтверждённым родителем. */
  async addDiagnosis(ownerId: string, id: string, input: { code: string; name?: string }) {
    await this.mine(ownerId, id);
    const d = await this.db.diagnosis.create({ data: { childId: id, code: input.code, name: input.name, confirmedByParent: true } });
    await this.audit.log(ownerId, "diagnosis.add", "Child", id);
    return { id: d.id, code: d.code, name: d.name, confirmedByParent: d.confirmedByParent };
  }

  async removeDiagnosis(ownerId: string, id: string, diagnosisId: string) {
    await this.mine(ownerId, id);
    const r = await this.db.diagnosis.deleteMany({ where: { id: diagnosisId, childId: id } });
    if (!r.count) throw new NotFoundException();
  }

  async remove(ownerId: string, id: string) {
    await this.mine(ownerId, id);
    await this.db.child.delete({ where: { id } }); // диагнозы, оценки, напоминания, обжалования каскадом; документы остаются без привязки
    await this.audit.log(ownerId, "child.delete", "Child", id);
  }

  /**
   * Стирает всё, кроме имени и даты рождения: факты, диагнозы, оценки, документы с текстом и файлами, переписку.
   * Чужой ребёнок: 403. Сначала файлы, затем одна транзакция в БД.
   */
  async forget(ownerId: string, id: string) {
    const child = await this.db.child.findUnique({ where: { id }, select: { id: true, ownerId: true } });
    if (!child) throw new NotFoundException();
    if (child.ownerId !== ownerId) throw new ForbiddenException();

    const docs = await this.db.document.findMany({ where: { ownerId, childId: id }, select: { id: true, s3Key: true } });
    for (const doc of docs) await this.storage.delete(doc.s3Key);

    const conversations = await this.db.conversation.findMany({ where: { ownerId, childId: id }, select: { id: true } });
    const conversationIds = conversations.map((row) => row.id);

    await this.db.$transaction(async (tx) => {
      if (conversationIds.length) await tx.agentRun.deleteMany({ where: { conversationId: { in: conversationIds } } });
      await tx.document.deleteMany({ where: { ownerId, childId: id } });
      await tx.diagnosis.deleteMany({ where: { childId: id } });
      await tx.eligibilityAssessment.deleteMany({ where: { childId: id } });
      await tx.conversation.deleteMany({ where: { ownerId, childId: id } });
      await tx.child.update({ where: { id }, data: { facts: {} } });
    });

    await this.audit.log(ownerId, "child.forget", "Child", id);
    return this.get(ownerId, id);
  }

  private async mine(ownerId: string, id: string) {
    const c = await this.db.child.findFirst({ where: { id, ownerId }, include: { diagnoses: { orderBy: { createdAt: "asc" } } } });
    if (!c) throw new NotFoundException();
    return c;
  }

  private view(c: { id: string; nickname: string; birthDate: Date; facts: unknown; createdAt: Date }, diagnoses: { id: string; code: string; name: string | null; confirmedByParent: boolean }[]) {
    return {
      id: c.id,
      nickname: c.nickname,
      birthDate: c.birthDate.toISOString().slice(0, 10),
      facts: c.facts,
      diagnoses: diagnoses.map((d) => ({ id: d.id, code: d.code, name: d.name, confirmedByParent: d.confirmedByParent })),
      createdAt: c.createdAt,
    };
  }
}
