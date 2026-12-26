import { Inject, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { EMAIL_SENDER, type EmailSender } from "../mail/email-sender";

export type MailLang = "he" | "ru";
export type AuthMail = "verify" | "reset" | "exists";

const TEXTS: Record<MailLang, Record<AuthMail, { subject: string; text: (link: string) => string }>> = {
  ru: {
    verify: { subject: "Подтвердите email", text: (l) => `Чтобы закончить регистрацию, откройте ссылку (действует 24 часа):\n${l}\n\nЕсли это были не вы, ничего не делайте.` },
    reset: { subject: "Новый пароль", text: (l) => `Чтобы задать новый пароль, откройте ссылку (действует 1 час):\n${l}\n\nЕсли это были не вы, ничего не делайте.` },
    exists: { subject: "У вас уже есть учётная запись", text: (l) => `Кто-то пытался зарегистрироваться с этим адресом. Если это вы, войдите:\n${l}` },
  },
  he: {
    verify: { subject: "אימות כתובת הדוא״ל", text: (l) => `כדי להשלים את ההרשמה, פתחו את הקישור (תקף 24 שעות):\n${l}\n\nאם לא אתם ביקשתם, אין צורך לעשות דבר.` },
    reset: { subject: "סיסמה חדשה", text: (l) => `כדי להגדיר סיסמה חדשה, פתחו את הקישור (תקף שעה):\n${l}\n\nאם לא אתם ביקשתם, אין צורך לעשות דבר.` },
    exists: { subject: "כבר יש לכם חשבון", text: (l) => `מישהו ניסה להירשם עם הכתובת הזו. אם זה אתם, היכנסו:\n${l}` },
  },
};

const PATHS: Record<AuthMail, string> = { verify: "/verify-email", reset: "/reset-password", exists: "/login" };

@Injectable()
export class AuthMailService {
  private readonly log = new Logger("AuthMail");

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
  ) {}

  async send(kind: AuthMail, to: string, lang: MailLang, token?: string): Promise<void> {
    // токен в #фрагменте: он не уходит на сервер и не попадает в его логи
    const link = `${this.cfg.APP_URL.replace(/\/$/, "")}${PATHS[kind]}${token ? `#token=${token}` : ""}`;
    if (!this.cfg.MAIL_FROM) {
      // только разработка: на проде конфиг не даст запуститься без MAIL_FROM
      this.log.warn(`MAIL_FROM не задан, письмо "${kind}" не отправлено. Ссылка: ${link}`);
      return;
    }
    const { subject, text } = TEXTS[lang][kind];
    try {
      await this.sender.send({ to, subject, text: text(link) });
    } catch (error) {
      this.log.error(`письмо "${kind}" не отправлено: ${error instanceof Error ? error.message : String(error)}`);
      throw new ServiceUnavailableException({ code: "MAIL_FAILED" });
    }
  }
}
