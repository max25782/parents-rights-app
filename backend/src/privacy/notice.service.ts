import { Inject, Injectable } from "@nestjs/common";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { DAY_MS } from "./retention.util";
import { NOTIFIER, type Notifier } from "./notifier";

/** Предупреждения: за 7 дней и за 2 дня до удаления документов. Каждое отправляется один раз. */
const STAGES = [
  { stage: 2, withinDays: 2 }, // сначала ближайшее, чтобы документ не получил два письма сразу
  { stage: 1, withinDays: 7 },
] as const;

@Injectable()
export class NoticeService {
  constructor(
    private readonly db: RdsPrismaService,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
  ) {}

  async notifyUpcoming(now = new Date()): Promise<{ owners: number; documents: number }> {
    let owners = 0;
    let documents = 0;
    for (const { stage, withinDays } of STAGES) {
      const docs = await this.db.document.findMany({
        where: {
          status: { not: "UPLOADING" },
          expiryNoticeStage: { lt: stage },
          expiresAt: { gt: now, lte: new Date(now.getTime() + withinDays * DAY_MS) },
        },
        select: { id: true, ownerId: true, expiresAt: true },
      });
      const byOwner = new Map<string, typeof docs>();
      for (const d of docs) byOwner.set(d.ownerId, [...(byOwner.get(d.ownerId) ?? []), d]);

      for (const [ownerId, list] of byOwner) {
        const earliest = new Date(Math.min(...list.map((d) => d.expiresAt!.getTime())));
        try {
          await this.notifier.documentsExpiring(ownerId, { count: list.length, earliest });
        } catch {
          continue; // не отметили как отправленное: повторим в следующий запуск
        }
        await this.db.document.updateMany({ where: { id: { in: list.map((d) => d.id) } }, data: { expiryNoticeStage: stage } });
        owners++;
        documents += list.length;
      }
    }
    return { owners, documents };
  }
}
