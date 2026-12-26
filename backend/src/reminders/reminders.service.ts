import { Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { NOTIFIER, type Notifier } from "../privacy/notifier";
import { RdsPrismaService } from "../rds/rds-prisma.service";

const DAY = 86_400_000;
/** За сколько дней до срока напоминаем. */
export const REMIND_BEFORE_DAYS = [7, 2];

@Injectable()
export class RemindersService {
  private readonly log = new Logger(RemindersService.name);

  constructor(
    private readonly db: RdsPrismaService,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
  ) {}

  /** Заново расставляет напоминания к сроку: старые неотправленные заменяются. */
  async scheduleDeadline(ownerId: string, childId: string | null, kind: string, deadline: Date, ref: { appealId: string }, now = new Date()) {
    await this.clear(ref.appealId);
    const rows = REMIND_BEFORE_DAYS.map((d) => new Date(deadline.getTime() - d * DAY)).filter((t) => t.getTime() > now.getTime());
    if (rows.length) {
      await this.db.reminder.createMany({ data: rows.map((dueAt) => ({ ownerId, childId, kind, dueAt, payload: { ...ref, deadline: deadline.toISOString() } })) });
    }
    return rows.length;
  }

  /** Неотправленные напоминания по обжалованию (при закрытии или удалении). */
  async clear(appealId: string) {
    await this.db.reminder.deleteMany({ where: { sentAt: null, payload: { path: ["appealId"], equals: appealId } } });
  }

  async upcoming(ownerId: string) {
    const rows = await this.db.reminder.findMany({ where: { ownerId, sentAt: null }, orderBy: { dueAt: "asc" }, take: 50 });
    return rows.map((r) => ({ id: r.id, kind: r.kind, dueAt: r.dueAt, payload: r.payload }));
  }

  async remove(ownerId: string, id: string) {
    const r = await this.db.reminder.deleteMany({ where: { id, ownerId } });
    if (!r.count) throw new NotFoundException();
  }

  /** Раз в час: отправить наступившие напоминания. Упавшее остаётся неотправленным и повторится в следующий запуск. */
  async sendDue(now = new Date()): Promise<{ sent: number; skipped: number; failed: number }> {
    const due = await this.db.reminder.findMany({ where: { sentAt: null, dueAt: { lte: now } }, orderBy: { dueAt: "asc" }, take: 200 });
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    for (const r of due) {
      const payload = r.payload as { appealId?: string };
      // закрытое или удалённое обжалование: напоминание не нужно
      if (payload.appealId) {
        const appeal = await this.db.appeal.findUnique({ where: { id: payload.appealId }, select: { status: true } });
        if (!appeal || appeal.status === "SUBMITTED" || appeal.status === "CLOSED") {
          await this.db.reminder.update({ where: { id: r.id }, data: { sentAt: now } });
          skipped++;
          continue;
        }
      }
      try {
        await this.notifier.reminderDue(r.ownerId, { kind: r.kind, dueAt: new Date((payload as { deadline?: string }).deadline ?? r.dueAt), payload: payload as Record<string, unknown> });
        await this.db.reminder.update({ where: { id: r.id }, data: { sentAt: now } });
        sent++;
      } catch (e) {
        failed++;
        this.log.warn(`напоминание ${r.id} не отправлено: ${(e as Error).message}`);
      }
    }
    return { sent, skipped, failed };
  }
}
