import { Inject, Injectable, Logger } from "@nestjs/common";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { OBJECT_STORAGE, type ObjectStorage } from "../storage/object-storage";
import { AuditService } from "./audit.service";
import { DAY_MS } from "./retention.util";

export interface SweepResult {
  documents: number;
  conversations: number;
  staleUploads: number;
  failed: number;
}

/** Удаляет просроченные документы и переписку. Запускается по расписанию (BullMQ) раз в час. */
@Injectable()
export class SweeperService {
  private readonly log = new Logger(SweeperService.name);

  constructor(
    private readonly db: RdsPrismaService,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async sweep(now = new Date(), batch = 100): Promise<SweepResult> {
    const result: SweepResult = { documents: 0, conversations: 0, staleUploads: 0, failed: 0 };

    // 1. документы с истёкшим сроком; expiresAt = null (хранить) сюда не попадает
    result.documents += await this.deleteDocuments({ expiresAt: { lte: now } }, batch, result, "retention.expired");

    // 2. загрузки, которые так и не подтвердили (родитель закрыл вкладку): чистим через сутки
    result.staleUploads += await this.deleteDocuments(
      { status: "UPLOADING", uploadedAt: { lt: new Date(now.getTime() - DAY_MS) } },
      batch,
      result,
      "retention.stale-upload",
    );

    // 3. переписка: сообщения уходят каскадом; состояние интервью живёт в самой Conversation
    const convs = await this.db.conversation.findMany({ where: { expiresAt: { lte: now } }, select: { id: true } });
    if (convs.length) {
      const ids = convs.map((c) => c.id);
      await this.db.agentRun.deleteMany({ where: { conversationId: { in: ids } } });
      const del = await this.db.conversation.deleteMany({ where: { id: { in: ids } } });
      result.conversations = del.count;
      await this.audit.log(null, "retention.expired-conversations", "Conversation", undefined, { count: del.count });
    }

    if (result.documents || result.conversations || result.staleUploads || result.failed) this.log.log(JSON.stringify(result));
    return result;
  }

  private async deleteDocuments(where: object, batch: number, result: SweepResult, action: string): Promise<number> {
    let deleted = 0;
    for (;;) {
      const docs = await this.db.document.findMany({ where, take: batch, orderBy: { uploadedAt: "asc" } });
      if (docs.length === 0) return deleted;
      let progressed = 0;
      for (const d of docs) {
        try {
          await this.storage.delete(d.s3Key); // сначала файл: если не удалился, строку не трогаем и повторим в следующий раз
          await this.db.document.delete({ where: { id: d.id } });
          await this.audit.log(null, action, "Document", d.id);
          progressed++;
        } catch (e) {
          result.failed++;
          this.log.error(`не удалось удалить документ ${d.id}: ${e instanceof Error ? e.message : e}`);
        }
      }
      deleted += progressed;
      if (progressed === 0) return deleted; // не крутимся вхолостую, если всё падает
    }
  }
}
