import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Inject, Logger } from "@nestjs/common";
import type { Job } from "bullmq";
import { AgentNotConnectedError, DOCUMENT_READER, type DocumentReaderAgent } from "../agents/contracts";
import { DOCUMENTS_QUEUE } from "../queue/queue.constants";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { OBJECT_STORAGE, type ObjectStorage } from "../storage/object-storage";
import { DocumentFollowupService } from "./document-followup.service";
import { validateExtractedFields } from "./extraction-validation";

/** Сколько раз пробуем прочитать документ, прежде чем сдаться (совпадает с attempts при постановке в очередь). */
export const READ_ATTEMPTS = 3;

/**
 * Разбор загруженного документа: файл из S3 -> читающий агент -> поля в ExtractedField -> NEEDS_REVIEW,
 * чтобы родитель подтвердил прочитанное. Агент не подключён: документ остаётся доступным, родитель вводит данные вручную
 * (failureCode = READER_UNAVAILABLE). В журнал пишутся только id и коды: ни имён, ни текста документа.
 */
@Processor(DOCUMENTS_QUEUE, { lockDuration: 180_000 })
export class DocumentProcessor extends WorkerHost {
  private readonly log = new Logger(DocumentProcessor.name);

  constructor(
    private readonly db: RdsPrismaService,
    @Inject(DOCUMENT_READER) private readonly reader: DocumentReaderAgent,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly followup: DocumentFollowupService,
  ) {
    super();
  }

  async process(job: Job<{ documentId?: string; childId?: string }>) {
    if (job.name === "followup") {
      if (job.data.childId) await this.followup.deliver(job.data.childId);
      return;
    }
    const documentId = job.data.documentId;
    if (!documentId) return;
    const doc = await this.db.document.findUnique({ where: { id: documentId } });
    if (!doc) return; // документ уже удалён (родителем или сроком хранения)
    if (doc.status !== "UPLOADED" && doc.status !== "PROCESSING") return;
    await this.db.document.update({ where: { id: documentId }, data: { status: "PROCESSING", failureCode: null } });

    try {
      const bytes = await this.storage.read(doc.s3Key);
      const read = await this.reader.read({ mime: doc.mime, bytes });
      const documentText = read.text?.trim() || read.fields.map((field) => field.quote ?? "").filter(Boolean).join("\n") || undefined;
      const result = { ...read, fields: validateExtractedFields(read.fields, documentId, documentText) };
      // документ могли удалить, пока шло чтение
      const still = await this.db.document.findUnique({ where: { id: documentId }, select: { id: true } });
      if (!still) return;
      await this.db.$transaction([
        this.db.extractedField.deleteMany({ where: { documentId } }),
        this.db.extractedField.createMany({
          data: result.fields.map((f) => ({ documentId, fieldKey: f.fieldKey, value: f.value, page: f.page, quote: f.quote, ocrMatch: f.ocrMatch })),
        }),
        this.db.document.update({ where: { id: documentId }, data: { status: "NEEDS_REVIEW", kind: result.kind } }),
      ]);
      await this.followup.schedule(doc.childId);
    } catch (e) {
      if (e instanceof AgentNotConnectedError) {
        await this.db.document.update({ where: { id: documentId }, data: { status: "NEEDS_REVIEW", failureCode: "READER_UNAVAILABLE" } });
        await this.followup.schedule(doc.childId);
        return;
      }
      this.log.warn(`документ ${documentId}: чтение не удалось (${(e as Error).name})`);
      if (job.attemptsMade + 1 >= (job.opts.attempts ?? READ_ATTEMPTS)) {
        await this.db.document.update({ where: { id: documentId }, data: { status: "FAILED", failureCode: "READ_ERROR" } });
        await this.followup.schedule(doc.childId);
        return;
      }
      throw e; // BullMQ повторит позже
    }
  }

}
