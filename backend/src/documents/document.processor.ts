import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Inject, Logger } from "@nestjs/common";
import type { Job } from "bullmq";
import { AgentNotConnectedError, DOCUMENT_READER, type DocumentReaderAgent } from "../agents/contracts";
import { DOCUMENTS_QUEUE } from "../queue/queue.constants";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { OBJECT_STORAGE, type ObjectStorage } from "../storage/object-storage";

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
  ) {
    super();
  }

  async process(job: Job<{ documentId: string }>) {
    const { documentId } = job.data;
    const doc = await this.db.document.findUnique({ where: { id: documentId } });
    if (!doc) return; // документ уже удалён (родителем или сроком хранения)
    if (doc.status !== "UPLOADED" && doc.status !== "PROCESSING") return;
    await this.db.document.update({ where: { id: documentId }, data: { status: "PROCESSING", failureCode: null } });

    try {
      const bytes = await this.storage.read(doc.s3Key);
      const result = await this.reader.read({ mime: doc.mime, bytes });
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
      await this.sayWhatItIs(doc.childId, result.fields);
    } catch (e) {
      if (e instanceof AgentNotConnectedError) {
        await this.db.document.update({ where: { id: documentId }, data: { status: "NEEDS_REVIEW", failureCode: "READER_UNAVAILABLE" } });
        return;
      }
      this.log.warn(`документ ${documentId}: чтение не удалось (${(e as Error).name})`);
      if (job.attemptsMade + 1 >= (job.opts.attempts ?? READ_ATTEMPTS)) {
        await this.db.document.update({ where: { id: documentId }, data: { status: "FAILED", failureCode: "READ_ERROR" } });
        return;
      }
      throw e; // BullMQ повторит позже
    }
  }

  /** Короткое объяснение документа — сообщение ассистента, не ответ на вопрос анкеты. */
  private async sayWhatItIs(childId: string | null, fields: { fieldKey: string; value: string }[]) {
    const explanation = fields.find((field) => field.fieldKey === "benefit" && field.value !== "letter")?.value;
    if (!explanation || !childId) return;
    const conversation = await this.db.conversation.findFirst({ where: { childId }, orderBy: { createdAt: "desc" } });
    if (!conversation) return;
    const already = await this.db.message.findFirst({ where: { conversationId: conversation.id, content: explanation } });
    if (already) return;
    await this.db.message.create({ data: { conversationId: conversation.id, role: "ASSISTANT", content: explanation } });
  }
}
