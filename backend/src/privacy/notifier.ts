import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { SupabaseAdminService } from "./supabase-admin.service";

export const NOTIFIER = Symbol("NOTIFIER");
export const EMAIL_SENDER = Symbol("EMAIL_SENDER");

export interface Notifier {
  /** Предупредить родителя, что документы скоро удалятся. Текст письма и каналы живут здесь, не в бизнес-коде. */
  documentsExpiring(ownerId: string, info: { count: number; earliest: Date }): Promise<void>;
  /** Напоминание (срок возражения и т.п.). payload: только идентификаторы и даты. */
  reminderDue(ownerId: string, info: { kind: string; dueAt: Date; payload: Record<string, unknown> }): Promise<void>;
}

export interface EmailSender {
  send(msg: { to: string; subject: string; text: string }): Promise<void>;
}

/** Без почты: пишет в лог только id владельца и числа. */
@Injectable()
export class LogNotifier implements Notifier {
  private readonly log = new Logger("Notifier");
  async documentsExpiring(ownerId: string, info: { count: number; earliest: Date }) {
    this.log.log(`owner ${ownerId}: ${info.count} док. удалятся не позже ${info.earliest.toISOString()}`);
  }
  async reminderDue(ownerId: string, info: { kind: string; dueAt: Date }) {
    this.log.log(`owner ${ownerId}: напоминание ${info.kind} на ${info.dueAt.toISOString()}`);
  }
}

@Injectable()
export class SesEmailSender implements EmailSender {
  private readonly ses: SESv2Client;
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {
    this.ses = new SESv2Client({ region: cfg.SES_REGION });
  }
  async send({ to, subject, text }: { to: string; subject: string; text: string }) {
    await this.ses.send(
      new SendEmailCommand({
        FromEmailAddress: this.cfg.MAIL_FROM,
        Destination: { ToAddresses: [to] },
        Content: { Simple: { Subject: { Data: subject, Charset: "UTF-8" }, Body: { Text: { Data: text, Charset: "UTF-8" } } } },
      }),
    );
  }
}

const dateRu = (d: Date) => d.toLocaleDateString("ru-RU", { timeZone: "Asia/Jerusalem" });

/**
 * Письма родителю. Адрес берётся из Supabase Auth по id в момент отправки и нигде не хранится.
 * В тексте нет имён и диагнозов: письмо может прочитать кто угодно с доступом к почте.
 */
@Injectable()
export class EmailNotifier implements Notifier {
  private readonly log = new Logger("EmailNotifier");
  constructor(
    private readonly supabase: SupabaseAdminService,
    @Inject(EMAIL_SENDER) private readonly mail: EmailSender,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  private async to(ownerId: string) {
    const email = await this.supabase.getEmail(ownerId);
    if (!email) this.log.warn(`owner ${ownerId}: адрес не найден, письмо не отправлено`);
    return email;
  }

  async documentsExpiring(ownerId: string, info: { count: number; earliest: Date }) {
    const to = await this.to(ownerId);
    if (!to) throw new Error("нет адреса"); // не отмечаем как отправленное: повторим в следующий запуск
    await this.mail.send({
      to,
      subject: "Ваши документы скоро будут удалены",
      text: `Документы в сервисе (${info.count} шт.) будут удалены не позже ${dateRu(info.earliest)}.\nЕсли они ещё нужны, продлите срок хранения в настройках: ${this.cfg.APP_URL}\n\nПо умолчанию мы удаляем документы и переписку через 30 дней.`,
    });
  }

  async reminderDue(ownerId: string, info: { kind: string; dueAt: Date; payload: Record<string, unknown> }) {
    const to = await this.to(ownerId);
    if (!to) throw new Error("нет адреса");
    const text =
      info.kind === "appeal_deadline"
        ? `Срок подачи возражения заканчивается ${dateRu(info.dueAt)}.\nОткройте раздел «Отказ» и проверьте черновик: ${this.cfg.APP_URL}`
        : `Напоминание на ${dateRu(info.dueAt)}: ${this.cfg.APP_URL}`;
    await this.mail.send({ to, subject: "Напоминание о сроке", text });
  }
}
