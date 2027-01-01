import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { randomUUID } from "node:crypto";
import type { Queue } from "bullmq";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { AuditService } from "../privacy/audit.service";
import { RetentionService } from "../privacy/retention.service";
import { DOCUMENTS_QUEUE } from "../queue/queue.constants";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { LocalDiskStorage } from "../storage/local.storage";
import { OBJECT_STORAGE, type ObjectStorage } from "../storage/object-storage";
import { DocumentFollowupService } from "./document-followup.service";

export const ALLOWED_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic"] as const;

@Injectable()
export class DocumentsService {
  constructor(
    private readonly db: RdsPrismaService,
    private readonly retention: RetentionService,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @InjectQueue(DOCUMENTS_QUEUE) private readonly queue: Queue,
    private readonly followup: DocumentFollowupService,
  ) {}

  /** Шаг 1: заводим запись со сроком жизни и отдаём форму для прямой загрузки в S3. */
  async createUpload(ownerId: string, input: { mime: string; childId?: string }) {
    if (input.childId) {
      const child = await this.db.child.findFirst({ where: { id: input.childId, ownerId }, select: { id: true } });
      if (!child) throw new NotFoundException();
    }
    const { expiresAt, tag } = await this.retention.expiryFor(ownerId);
    // имя файла в ключ не кладём: оно может содержать имя ребёнка
    const key = `docs/${ownerId}/${randomUUID()}`;
    const doc = await this.db.document.create({
      data: { ownerId, childId: input.childId, s3Key: key, mime: input.mime, expiresAt, status: "UPLOADING" },
    });
    await this.followup.openBatch(input.childId ?? null);
    const direct = this.cfg.STORAGE_DRIVER === "local";
    const post = direct
      ? { url: "", fields: {} }
      : await this.storage.createUploadPost(key, {
          mime: input.mime,
          maxBytes: this.cfg.MAX_UPLOAD_MB * 1024 * 1024,
          retention: tag,
        });
    await this.audit.log(ownerId, "document.upload-url", "Document", doc.id);
    return { documentId: doc.id, upload: post, direct, expiresAt };
  }

  /** Файл пришёл на сервер (локальный диск). В бакет браузер грузит сам, этот шаг там не нужен. */
  async saveContent(ownerId: string, id: string, body: Buffer) {
    const doc = await this.mine(ownerId, id);
    if (doc.status !== "UPLOADING") throw new ConflictException({ code: "ALREADY_UPLOADED" });
    if (body.length === 0) throw new BadRequestException({ code: "EMPTY_FILE" });
    if (body.length > this.cfg.MAX_UPLOAD_MB * 1024 * 1024) throw new PayloadTooLargeException();
    if (!matchesDeclaredMime(doc.mime, body)) throw new BadRequestException({ code: "MIME_MISMATCH" });
    await this.storage.write(doc.s3Key, body);
    return { ok: true };
  }

  /** Короткая ссылка на файл, который лежит на диске сервера. */
  async openLocal(token: string): Promise<{ mime: string; bytes: Buffer } | null> {
    if (!(this.storage instanceof LocalDiskStorage)) return null;
    const key = this.storage.takeLink(token);
    if (!key) return null;
    const doc = await this.db.document.findFirst({ where: { s3Key: key }, select: { mime: true } });
    if (!doc) return null;
    return { mime: doc.mime, bytes: await this.storage.read(key) };
  }

  /** Шаг 2: файл загружен. Проверяем, что он есть и не больше лимита, и ставим задачу на разбор. */
  async confirm(ownerId: string, id: string) {
    const doc = await this.mine(ownerId, id);
    if (doc.status !== "UPLOADING") return this.view(doc);
    const head = await this.storage.head(doc.s3Key);
    if (!head) throw new ConflictException({ code: "NOT_UPLOADED" });
    if (head.size > this.cfg.MAX_UPLOAD_MB * 1024 * 1024) {
      await this.remove(ownerId, id);
      throw new PayloadTooLargeException();
    }
    const updated = await this.db.document.update({ where: { id }, data: { status: "UPLOADED", sizeBytes: head.size } });
    // в очередь уходит только идентификатор: текста документа в Redis нет
    await this.queue.add("process", { documentId: id }, { attempts: 3, backoff: { type: "exponential", delay: 10_000 }, removeOnComplete: 100, removeOnFail: 500 });
    await this.audit.log(ownerId, "document.confirm", "Document", id);
    return this.view(updated);
  }

  async assertChild(ownerId: string, childId: string) {
    const child = await this.db.child.findFirst({ where: { id: childId, ownerId }, select: { id: true } });
    if (!child) throw new NotFoundException();
  }

  async list(ownerId: string) {
    const docs = await this.db.document.findMany({ where: { ownerId, status: { not: "UPLOADING" } }, orderBy: { uploadedAt: "desc" } });
    return docs.map((d) => this.view(d));
  }

  async downloadUrl(ownerId: string, id: string) {
    const doc = await this.mine(ownerId, id);
    return { url: await this.storage.createDownloadUrl(doc.s3Key, 300) };
  }

  /** Родитель удаляет документ сам: сначала файл, потом запись (поля каскадом). */
  async remove(ownerId: string, id: string) {
    const doc = await this.mine(ownerId, id);
    await this.storage.delete(doc.s3Key);
    await this.db.document.delete({ where: { id } });
    await this.audit.log(ownerId, "document.delete", "Document", id);
  }

  private async mine(ownerId: string, id: string) {
    const doc = await this.db.document.findFirst({ where: { id, ownerId } });
    if (!doc) throw new NotFoundException(); // чужой документ неотличим от несуществующего
    return doc;
  }

  private view(d: { id: string; mime: string; sizeBytes: number | null; status: string; kind: string | null; failureCode: string | null; uploadedAt: Date; expiresAt: Date | null; childId: string | null }) {
    return { id: d.id, mime: d.mime, sizeBytes: d.sizeBytes, status: d.status, kind: d.kind, failureCode: d.failureCode, uploadedAt: d.uploadedAt, expiresAt: d.expiresAt, childId: d.childId };
  }
}

function matchesDeclaredMime(mime: string, body: Buffer): boolean {
  if (mime === "application/pdf") return body.subarray(0, 5).toString("latin1") === "%PDF-";
  if (mime === "image/jpeg") return body[0] === 0xff && body[1] === 0xd8;
  if (mime === "image/png") return body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === "image/webp") return body.subarray(0, 4).toString("latin1") === "RIFF" && body.subarray(8, 12).toString("latin1") === "WEBP";
  if (mime === "image/heic") return body.length > 12 && body.subarray(4, 8).toString("latin1") === "ftyp";
  return false;
}
