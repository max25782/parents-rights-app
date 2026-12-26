import { Injectable } from "@nestjs/common";
import { RdsPrismaService } from "../rds/rds-prisma.service";

/** Журнал действий. Содержимого документов и сообщений в нём нет, только кто, что и над чем. */
@Injectable()
export class AuditService {
  constructor(private readonly db: RdsPrismaService) {}

  async log(actorId: string | null, action: string, entity?: string, entityId?: string, meta?: Record<string, unknown>) {
    await this.db.auditLog.create({
      data: { actorId, action, entity, entityId, meta: (meta ?? undefined) as object | undefined },
    });
  }
}
