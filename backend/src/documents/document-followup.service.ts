import { InjectQueue } from "@nestjs/bullmq";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Job, Queue } from "bullmq";
import { KnowledgeService } from "../knowledge/knowledge.service";
import { diagnosisCodes, mergeDiagnosisCodes, sanitizeFacts, withDiagnoses } from "../knowledge/fact-catalog";
import { DOCUMENTS_QUEUE } from "../queue/queue.constants";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { OBJECT_STORAGE, type ObjectStorage } from "../storage/object-storage";
import { aggregateChildDocuments } from "./child-document-profile";
import { batchKey, composeFollowup, documentSignature, type FollowupLang } from "./document-followup";

const UPLOADING_TTL_MS = 10 * 60 * 1000;
const OPEN_BATCH_FALLBACK_MS = 60_000;

@Injectable()
export class DocumentFollowupService {
  private readonly log = new Logger(DocumentFollowupService.name);

  constructor(
    private readonly db: RdsPrismaService,
    private readonly knowledge: KnowledgeService,
    @InjectQueue(DOCUMENTS_QUEUE) private readonly queue: Queue,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  /** Первая заявка на загрузку открывает пачку: автоответ ждёт клиента или «אין עוד». */
  async openBatch(childId: string | null) {
    if (!childId) return;
    await this.patchConversation(childId, { docBatchOpen: true, docBatchAt: Date.now() });
  }

  /** Клиент закончил выбор файлов или родитель написал «אין עוד». */
  async closeBatch(childId: string | null) {
    if (!childId) return;
    await this.patchConversation(childId, { docBatchOpen: false, docBatchAt: Date.now() });
    await this.schedule(childId);
  }

  /** После последнего файла пачки ждём несколько секунд и пишем одно сообщение. Активную задачу не снимаем. */
  async schedule(childId: string | null) {
    if (!childId) return;
    const jobId = `followup-${childId}`;
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === "active") return;
      if (state === "delayed" || state === "waiting") {
        await existing.changeDelay(followupDelayMs()).catch(() => undefined);
        return;
      }
      await existing.remove().catch(() => undefined);
    }
    await this.queue.add("followup", { childId }, { jobId, delay: followupDelayMs(), removeOnComplete: 100, removeOnFail: 50 });
  }

  async deliver(childId: string) {
    const pending = await this.pendingCount(childId);
    const conversation = await this.db.conversation.findFirst({ where: { childId }, orderBy: { createdAt: "desc" } });
    const state = ((conversation?.state ?? {}) as Record<string, unknown>);
    if (pending > 0 || this.batchStillOpen(state)) {
      await this.schedule(childId);
      return;
    }
    const child = await this.db.child.findUnique({ where: { id: childId } });
    if (!child) return;
    if (!conversation) return;

    const docs = await this.db.document.findMany({
      where: { childId, status: { in: ["NEEDS_REVIEW", "READY", "FAILED"] } },
      include: { fields: true },
      orderBy: { uploadedAt: "asc" },
    });
    if (docs.length === 0) return;

    const documents = docs.map((doc) => ({
      id: doc.id,
      kind: doc.kind,
      status: doc.status,
      failureCode: doc.failureCode,
      fields: doc.fields.map((field) => ({ fieldKey: field.fieldKey, value: field.value, quote: field.quote })),
    }));
    const announced = Array.isArray(state.docFollowupSignatures) ? state.docFollowupSignatures.filter((item): item is string => typeof item === "string") : [];
    const fresh = documents.filter((doc) => !announced.includes(documentSignature(doc)));
    if (fresh.length === 0) {
      await this.rescheduleIfNeeded(childId);
      return;
    }
    const key = batchKey(fresh);

    const facts = { ...sanitizeFacts(child.facts as Record<string, unknown>) };
    const age = Math.floor((Date.now() - child.birthDate.getTime()) / (365.25 * 86_400_000));
    facts.child_age_years = age;
    const aggregated = aggregateChildDocuments(childId, docs.map((doc) => ({
      id: doc.id,
      childId: doc.childId,
      kind: doc.kind,
      status: doc.status,
      failureCode: doc.failureCode,
      fields: doc.fields.map((field) => ({ fieldKey: field.fieldKey, value: field.value, quote: field.quote, parentConfirmed: field.parentConfirmed })),
    })));
    Object.assign(facts, withDiagnoses(facts, mergeDiagnosisCodes(diagnosisCodes(facts), diagnosisCodes(aggregated.questionFacts))));
    const residence = typeof facts.residence === "string" ? facts.residence : undefined;
    let benefits: Awaited<ReturnType<KnowledgeService["assess"]>> = [];
    try {
      benefits = await this.knowledge.assess(facts, residence);
    } catch (e) {
      this.log.warn(`база знаний недоступна для автоответа: ${(e as Error).name}`);
    }

    const lang: FollowupLang = state.uiLang === "ru" ? "ru" : "he";
    const text = composeFollowup({ lang, childName: child.nickname, documents: fresh, benefits });
    await this.db.message.create({ data: { conversationId: conversation.id, role: "ASSISTANT", content: text } });
    await this.db.conversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: new Date(), state: { ...state, docBatchOpen: false, docFollowupKey: key, docFollowupSignatures: [...new Set([...announced, ...fresh.map(documentSignature)])] } },
    });
    await this.rescheduleIfNeeded(childId);
  }

  private batchStillOpen(state: Record<string, unknown>): boolean {
    if (state.docBatchOpen !== true) return false;
    const at = typeof state.docBatchAt === "number" ? state.docBatchAt : 0;
    return Date.now() - at < OPEN_BATCH_FALLBACK_MS;
  }

  private async pendingCount(childId: string): Promise<number> {
    const docs = await this.db.document.findMany({ where: { childId, status: { in: ["UPLOADING", "UPLOADED", "PROCESSING"] } } });
    let pending = 0;
    for (const doc of docs) {
      if (doc.status === "UPLOADED" || doc.status === "PROCESSING") {
        pending += 1;
        continue;
      }
      if (Date.now() - doc.uploadedAt.getTime() > UPLOADING_TTL_MS) continue;
      const head = await this.storage.head(doc.s3Key).catch(() => null);
      if (!head) continue;
      pending += 1;
    }
    return pending;
  }

  private async rescheduleIfNeeded(childId: string) {
    const pending = await this.pendingCount(childId);
    const conversation = await this.db.conversation.findFirst({ where: { childId }, orderBy: { createdAt: "desc" } });
    const state = ((conversation?.state ?? {}) as Record<string, unknown>);
    if (pending > 0 || this.batchStillOpen(state)) {
      await this.schedule(childId);
      return;
    }
    const docs = await this.db.document.findMany({
      where: { childId, status: { in: ["NEEDS_REVIEW", "READY", "FAILED"] } },
      include: { fields: true },
    });
    const announced = Array.isArray(state.docFollowupSignatures) ? state.docFollowupSignatures.filter((item): item is string => typeof item === "string") : [];
    const fresh = docs.filter((doc) => !announced.includes(documentSignature({
      id: doc.id,
      kind: doc.kind,
      status: doc.status,
      failureCode: doc.failureCode,
      fields: doc.fields.map((field) => ({ fieldKey: field.fieldKey, value: field.value, quote: field.quote })),
    })));
    if (fresh.length) await this.schedule(childId);
  }

  private async patchConversation(childId: string, patch: Record<string, unknown>) {
    const conversation = await this.db.conversation.findFirst({ where: { childId }, orderBy: { createdAt: "desc" } });
    if (!conversation) return;
    const state = (conversation.state ?? {}) as Record<string, unknown>;
    await this.db.conversation.update({ where: { id: conversation.id }, data: { state: { ...state, ...patch } as object } });
  }
}

export function followupDelayMs(): number {
  const raw = Number(process.env.DOC_FOLLOWUP_MS ?? "4000");
  return Number.isFinite(raw) && raw >= 0 ? raw : 4000;
}

export type FollowupJob = Job<{ childId?: string }>;
