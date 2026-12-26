import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { Inject, Injectable } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config";

export const EMAIL_SENDER = Symbol("EMAIL_SENDER");

export interface EmailSender {
  send(msg: { to: string; subject: string; text: string }): Promise<void>;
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
