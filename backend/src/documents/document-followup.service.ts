import { InjectQueue } from "@nestjs/bullmq";
import { Injectable, Logger } from "@nestjs/common";
import type { Queue } from "bullmq";
import { KnowledgeService } from "../knowledge/knowledge.service";
import { diagnosisCodes, mergeDiagnosisCodes, sanitizeFacts, withDiagnoses } from "../knowledge/fact-catalog";
import { DOCUMENTS_QUEUE } from "../queue/queue.constants";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { aggregateChildDocuments } from "./child-document-profile";
import { batchKey, composeFollowup, documentSignature, type FollowupLang } from "./document-followup";

@Injectable()
export class DocumentFollowupService {
  private readonly log = new Logger(DocumentFollowupService.name);

  constructor(
    private readonly db: RdsPrismaService,
    private readonly knowledge: KnowledgeService,
    @InjectQueue(DOCUMENTS_QUEUE) private readonly queue: Queue,
  ) {}

  /** После последнего файла пачки ждём несколько секунд и пишем одно сообщение. */
  async schedule(childId: string | null) {
    if (!childId) return;
    const jobId = `followup-${childId}`;
    const existing = await this.queue.getJob(jobId);
    if (existing) await existing.remove().catch(() => undefined);
    await this.queue.add("followup", { childId }, { jobId, delay: followupDelayMs(), removeOnComplete: 100, removeOnFail: 50 });
  }

  async deliver(childId: string) {
    const pending = await this.db.document.count({ where: { childId, status: { in: ["UPLOADING", "UPLOADED", "PROCESSING"] } } });
    if (pending > 0) {
      await this.schedule(childId);
      return;
    }
    const child = await this.db.child.findUnique({ where: { id: childId } });
    if (!child) return;
    const conversation = await this.db.conversation.findFirst({ where: { childId }, orderBy: { createdAt: "desc" } });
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
    const state = (conversation.state ?? {}) as Record<string, unknown>;
    const announced = Array.isArray(state.docFollowupSignatures) ? state.docFollowupSignatures.filter((item): item is string => typeof item === "string") : [];
    const fresh = documents.filter((doc) => !announced.includes(documentSignature(doc)));
    if (fresh.length === 0) return;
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
      data: { lastMessageAt: new Date(), state: { ...state, docFollowupKey: key, docFollowupSignatures: [...new Set([...announced, ...fresh.map(documentSignature)])] } },
    });
  }
}

function followupDelayMs(): number {
  const raw = Number(process.env.DOC_FOLLOWUP_MS ?? "4000");
  return Number.isFinite(raw) && raw >= 0 ? raw : 4000;
}

