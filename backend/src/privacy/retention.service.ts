import { BadRequestException, Inject, Injectable, Logger } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { OBJECT_STORAGE, type ObjectStorage } from "../storage/object-storage";
import { AuditService } from "./audit.service";
import { computeExpiry, DEFAULT_SETTINGS, tagFor, type RetentionSettings } from "./retention.util";
import type { RetentionMode } from "../rds/generated/client";

export const CONSENT_TEXT_VERSION = "2026-11-v1";

@Injectable()
export class RetentionService {
  private readonly log = new Logger(RetentionService.name);

  constructor(
    private readonly db: RdsPrismaService,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  async getSettings(ownerId: string): Promise<RetentionSettings & { consentAt: Date | null }> {
    const s = await this.db.ownerSettings.findUnique({ where: { ownerId } });
    return s
      ? { retentionMode: s.retentionMode, keepUntil: s.keepUntil, consentAt: s.consentAt }
      : { ...DEFAULT_SETTINGS, consentAt: null };
  }

  /** Срок удаления для нового документа или после нового сообщения. */
  async expiryFor(ownerId: string, from = new Date()): Promise<{ expiresAt: Date | null; tag: "30d" | "keep" }> {
    const s = await this.getSettings(ownerId);
    return { expiresAt: computeExpiry(s, from, this.cfg.RETENTION_DEFAULT_DAYS), tag: tagFor(s) };
  }

  /**
   * Смена режима. Хранить дольше 30 дней можно только по явному согласию родителя.
   * Уже загруженные документы и чаты переносятся на новый срок, S3-теги обновляются.
   */
  async setMode(ownerId: string, input: { mode: RetentionMode; keepUntil?: Date; consent: boolean }) {
    if (input.mode !== "DEFAULT_30D" && !input.consent) {
      throw new BadRequestException({ code: "CONSENT_REQUIRED" });
    }
    if (input.mode === "UNTIL_DATE") {
      const max = Date.now() + 2 * 365 * 24 * 3600 * 1000;
      if (!input.keepUntil || input.keepUntil.getTime() <= Date.now() || input.keepUntil.getTime() > max) {
        throw new BadRequestException({ code: "INVALID_KEEP_UNTIL", message: "дата в будущем, не дальше двух лет" });
      }
    }

    const keepUntil = input.mode === "UNTIL_DATE" ? input.keepUntil! : null;
    const consentAt = input.mode === "DEFAULT_30D" ? null : new Date();
    await this.db.ownerSettings.upsert({
      where: { ownerId },
      create: { ownerId, retentionMode: input.mode, keepUntil, consentAt, consentTextVer: consentAt ? CONSENT_TEXT_VERSION : null },
      update: { retentionMode: input.mode, keepUntil, consentAt, consentTextVer: consentAt ? CONSENT_TEXT_VERSION : null },
    });

    // возврат к 30 дням отсчитывает срок от сегодняшнего дня, чтобы не удалить всё мгновенно
    const settings: RetentionSettings = { retentionMode: input.mode, keepUntil };
    const expiresAt = computeExpiry(settings, new Date(), this.cfg.RETENTION_DEFAULT_DAYS);
    await this.db.document.updateMany({ where: { ownerId }, data: { expiresAt, expiryNoticeStage: 0 } });
    await this.db.conversation.updateMany({ where: { ownerId }, data: { expiresAt } });

    const tag = tagFor(settings);
    const docs = await this.db.document.findMany({ where: { ownerId }, select: { s3Key: true } });
    for (const d of docs) {
      try {
        await this.storage.setRetentionTag(d.s3Key, tag);
      } catch (e) {
        this.log.error(`не удалось обновить тег ${d.s3Key}: ${e instanceof Error ? e.message : e}`);
      }
    }

    await this.audit.log(ownerId, "retention.set", "OwnerSettings", ownerId, { mode: input.mode, consentTextVer: consentAt ? CONSENT_TEXT_VERSION : null });
    return this.getSettings(ownerId);
  }
}
