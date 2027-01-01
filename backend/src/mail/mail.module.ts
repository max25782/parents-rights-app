import { Global, Module } from "@nestjs/common";
import { EMAIL_SENDER, SesEmailSender } from "./email-sender";

@Global()
@Module({
  providers: [SesEmailSender, { provide: EMAIL_SENDER, useExisting: SesEmailSender }],
  exports: [EMAIL_SENDER],
})
export class MailModule {}
