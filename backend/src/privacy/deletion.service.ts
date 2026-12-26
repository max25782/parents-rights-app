import { Inject, Injectable, Logger } from "@nestjs/common";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { OBJECT_STORAGE, type ObjectStorage } from "../storage/object-storage";
import { AuditService } from "./audit.service";
import { SupabaseAdminService } from "./supabase-admin.service";

interface Step {
  name: "s3" | "rds" | "supabase";
  status: "ok" | "failed" | "skipped";
  detail?: string;
}

export interface DeletionResult {
  requestId: string;
  completed: boolean;
  steps: Step[];
}

/**
 * «Удалить всё обо мне». Порядок важен:
 * 1) файлы в S3 (пока в RDS есть ключи, иначе файлы-сироты не найти),
 * 2) данные в RDS, 3) аккаунт в Supabase.
 * Если шаг упал, следующие не выполняются, запрос остаётся незавершённым и его можно повторить.
 */
@Injectable()
export class DeletionService {
  private readonly log = new Logger(DeletionService.name);

  constructor(
    private readonly db: RdsPrismaService,
    private readonly audit: AuditService,
    private readonly supabase: SupabaseAdminService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async deleteEverything(ownerId: string): Promise<DeletionResult> {
    const request = await this.db.deletionRequest.create({ data: { ownerId } });
    const steps: Step[] = [];
    const finish = async (completed: boolean): Promise<DeletionResult> => {
      await this.db.deletionRequest.update({
        where: { id: request.id },
        data: { steps: steps as unknown as object, completedAt: completed ? new Date() : null },
      });
      return { requestId: request.id, completed, steps };
    };

    // 1. S3
    const docs = await this.db.document.findMany({ where: { ownerId }, select: { id: true, s3Key: true } });
    let failed = 0;
    for (const d of docs) {
      try {
        await this.storage.delete(d.s3Key);
      } catch (e) {
        failed++;
        this.log.error(`S3: не удалён документ ${d.id}: ${e instanceof Error ? e.message : e}`);
      }
    }
    if (failed) {
      steps.push({ name: "s3", status: "failed", detail: `не удалено файлов: ${failed}` });
      return finish(false);
    }
    steps.push({ name: "s3", status: "ok", detail: `файлов: ${docs.length}` });

    // 2. RDS: всё, что связано с владельцем. Дочерние записи уходят каскадом.
    try {
      const convIds = (await this.db.conversation.findMany({ where: { ownerId }, select: { id: true } })).map((c) => c.id);
      await this.db.$transaction([
        this.db.agentRun.deleteMany({ where: { conversationId: { in: convIds } } }),
        this.db.document.deleteMany({ where: { ownerId } }),
        this.db.conversation.deleteMany({ where: { ownerId } }),
        this.db.reminder.deleteMany({ where: { ownerId } }),
        this.db.appeal.deleteMany({ where: { ownerId } }),
        this.db.child.deleteMany({ where: { ownerId } }),
        this.db.ownerSettings.deleteMany({ where: { ownerId } }),
        // журнал оставляем, но обрываем связь с человеком
        this.db.auditLog.updateMany({ where: { actorId: ownerId }, data: { actorId: null } }),
      ]);
      steps.push({ name: "rds", status: "ok" });
    } catch (e) {
      steps.push({ name: "rds", status: "failed", detail: e instanceof Error ? e.message : String(e) });
      return finish(false);
    }

    // 3. Supabase
    if (!this.supabase.configured) {
      steps.push({ name: "supabase", status: "skipped", detail: "SUPABASE_SERVICE_ROLE_KEY не задан: аккаунт остался" });
      await this.audit.log(null, "account.data-deleted", "DeletionRequest", request.id, { supabase: "skipped" });
      return finish(false);
    }
    try {
      await this.supabase.deleteUser(ownerId);
      steps.push({ name: "supabase", status: "ok" });
    } catch (e) {
      steps.push({ name: "supabase", status: "failed", detail: e instanceof Error ? e.message : String(e) });
      return finish(false);
    }
    await this.audit.log(null, "account.deleted", "DeletionRequest", request.id);
    return finish(true);
  }
}
