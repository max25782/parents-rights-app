import { BadRequestException, ConflictException, HttpException, HttpStatus, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { AgentOrchestrator } from "../agents/agent-orchestrator";
import { ADVOCATE, AgentNotConnectedError, CHECKER, type AdvocateAgent, type AdvocateOutput, type CheckerAgent } from "../agents/contracts";
import { KnowledgeService } from "../knowledge/knowledge.service";
import { AuditService } from "../privacy/audit.service";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { RemindersService } from "../reminders/reminders.service";
import type { AppealStatus } from "../rds/generated/client";

export const DRAFT_DISCLAIMER_RU =
  "Черновик подготовлен автоматически и не является юридической консультацией. Проверьте факты, даты и сроки до подачи; при сомнениях обратитесь к юристу или в организацию, принявшую решение.";

@Injectable()
export class AppealsService {
  constructor(
    private readonly db: RdsPrismaService,
    private readonly audit: AuditService,
    private readonly knowledge: KnowledgeService,
    private readonly orchestrator: AgentOrchestrator,
    private readonly reminders: RemindersService,
    @Inject(ADVOCATE) private readonly advocate: AdvocateAgent,
    @Inject(CHECKER) private readonly checker: CheckerAgent,
  ) {}

  async create(ownerId: string, input: { childId?: string; benefitSlug?: string; refusalDocumentId?: string; deadline?: Date }) {
    if (input.childId && !(await this.db.child.findFirst({ where: { id: input.childId, ownerId }, select: { id: true } }))) throw new NotFoundException();
    if (input.refusalDocumentId && !(await this.db.document.findFirst({ where: { id: input.refusalDocumentId, ownerId }, select: { id: true } }))) throw new NotFoundException();
    if (input.benefitSlug && !(await this.knowledge.getBySlug(input.benefitSlug))) throw new BadRequestException({ code: "UNKNOWN_BENEFIT" });
    const a = await this.db.appeal.create({
      data: { ownerId, childId: input.childId, benefitSlug: input.benefitSlug, refusalDocumentId: input.refusalDocumentId, deadline: input.deadline },
    });
    if (a.deadline) await this.reminders.scheduleDeadline(ownerId, a.childId, "appeal_deadline", a.deadline, { appealId: a.id });
    await this.audit.log(ownerId, "appeal.create", "Appeal", a.id);
    return this.view(a);
  }

  async list(ownerId: string) {
    const rows = await this.db.appeal.findMany({ where: { ownerId }, orderBy: { createdAt: "desc" } });
    return rows.map((a) => this.view(a));
  }

  async get(ownerId: string, id: string) {
    const a = await this.mine(ownerId, id);
    const drafts = await this.db.appealDraft.findMany({ where: { appealId: id }, orderBy: { version: "desc" } });
    return { ...this.view(a), drafts: drafts.map((d) => ({ version: d.version, text: d.text, createdAt: d.createdAt })) };
  }

  async update(ownerId: string, id: string, input: { status?: AppealStatus; deadline?: Date | null }) {
    const a = await this.mine(ownerId, id);
    const updated = await this.db.appeal.update({ where: { id }, data: { ...(input.status ? { status: input.status } : {}), ...(input.deadline !== undefined ? { deadline: input.deadline } : {}) } });
    const finished = updated.status === "SUBMITTED" || updated.status === "CLOSED";
    if (finished || !updated.deadline) await this.reminders.clear(id);
    else if (input.deadline !== undefined) await this.reminders.scheduleDeadline(ownerId, a.childId, "appeal_deadline", updated.deadline, { appealId: id });
    await this.audit.log(ownerId, "appeal.update", "Appeal", id);
    return this.view(updated);
  }

  async remove(ownerId: string, id: string) {
    await this.mine(ownerId, id);
    await this.reminders.clear(id);
    await this.db.appeal.delete({ where: { id } });
    await this.audit.log(ownerId, "appeal.delete", "Appeal", id);
  }

  /** Родитель сам правит текст: сохраняется как новая версия. */
  async saveManualDraft(ownerId: string, id: string, text: string) {
    await this.mine(ownerId, id);
    return this.addDraft(id, text);
  }

  /**
   * Черновик возражения. Адвокат пишет, проверяющий проверяет; отклонённое один раз пересматривается;
   * если проверки нет или она не пройдена, черновик родителю не отдаётся (fail closed).
   */
  async generateDraft(ownerId: string, id: string) {
    const a = await this.mine(ownerId, id);

    let refusalFields: { fieldKey: string; value: string }[] = [];
    if (a.refusalDocumentId) {
      const fields = await this.db.extractedField.findMany({ where: { documentId: a.refusalDocumentId } });
      if (fields.some((f) => !f.parentConfirmed)) throw new ConflictException({ code: "FIELDS_NOT_CONFIRMED", message: "Сначала подтвердите, что прочитано из письма." });
      refusalFields = fields.map((f) => ({ fieldKey: f.fieldKey, value: f.value }));
    }
    const benefit = a.benefitSlug ? await this.knowledge.getBySlug(a.benefitSlug) : null;
    const appealRules = benefit && benefit.data.appeal && typeof benefit.data.appeal === "object" ? [benefit.data.appeal as Record<string, unknown>] : [];
    const profile = await this.orchestrator.loadProfile(a.childId, { facts: {} });

    const input = { profile, benefitSlug: a.benefitSlug ?? undefined, refusalFields, appealRules };
    let out: AdvocateOutput;
    try {
      out = await this.advocate.draft(input);
    } catch (e) {
      if (e instanceof AgentNotConnectedError) throw new HttpException({ code: "AGENT_NOT_CONNECTED" }, HttpStatus.NOT_IMPLEMENTED);
      throw new HttpException({ code: "DRAFT_FAILED" }, HttpStatus.BAD_GATEWAY);
    }

    const verify = async (o: AdvocateOutput) => {
      try {
        return await this.checker.check({ answerRu: o.draftRu, evidence: o.evidence, profile });
      } catch {
        return null; // нет проверяющего или он упал: так же, как нет проверки
      }
    };
    let v = await verify(out);
    if (!v) throw new HttpException({ code: "DRAFT_UNVERIFIED", message: "Не удалось проверить черновик, поэтому он не показан." }, HttpStatus.SERVICE_UNAVAILABLE);
    if (v.verdict === "reject") {
      const problems = v.problems.map((p) => `[${p.issue}] ${p.claim}: ${p.explanation}`);
      try {
        out = await this.advocate.draft({ ...input, revision: { previousDraftRu: out.draftRu, problems } });
      } catch {
        throw new HttpException({ code: "DRAFT_REJECTED" }, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      v = await verify(out);
      if (!v) throw new HttpException({ code: "DRAFT_UNVERIFIED" }, HttpStatus.SERVICE_UNAVAILABLE);
      if (v.verdict === "reject") throw new HttpException({ code: "DRAFT_REJECTED", message: "Не получилось подготовить надёжный черновик. Лучше обратиться к юристу." }, HttpStatus.UNPROCESSABLE_ENTITY);
    }

    const deadline = a.deadline ? `\n\nСрок подачи: до ${a.deadline.toISOString().slice(0, 10)}.` : "";
    const caveat = v.verdict === "needs_caveat" && v.caveatRu ? `\n\n⚠️ ${v.caveatRu}` : "";
    const missing = out.missingInfo.length ? `\n\nНе хватает данных: ${out.missingInfo.join("; ")}.` : "";
    const text = `${out.draftRu}${caveat}${missing}${deadline}\n\n${DRAFT_DISCLAIMER_RU}`;
    await this.audit.log(ownerId, "appeal.draft", "Appeal", id);
    return this.addDraft(id, text);
  }

  private async addDraft(appealId: string, text: string) {
    for (let attempt = 0; ; attempt++) {
      const last = await this.db.appealDraft.findFirst({ where: { appealId }, orderBy: { version: "desc" }, select: { version: true } });
      try {
        const d = await this.db.appealDraft.create({ data: { appealId, version: (last?.version ?? 0) + 1, text } });
        return { version: d.version, text: d.text, createdAt: d.createdAt };
      } catch (e) {
        if (attempt >= 2) throw e; // два запроса одновременно взяли один номер версии
      }
    }
  }

  private async mine(ownerId: string, id: string) {
    const a = await this.db.appeal.findFirst({ where: { id, ownerId } });
    if (!a) throw new NotFoundException();
    return a;
  }

  private view(a: { id: string; childId: string | null; benefitSlug: string | null; refusalDocumentId: string | null; deadline: Date | null; status: string; createdAt: Date }) {
    return { id: a.id, childId: a.childId, benefitSlug: a.benefitSlug, refusalDocumentId: a.refusalDocumentId, deadline: a.deadline, status: a.status, createdAt: a.createdAt };
  }
}
