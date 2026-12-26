import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { PRIVACY_QUEUE } from "../queue/queue.constants";
import { AuditService } from "./audit.service";
import { DeletionService } from "./deletion.service";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { EMAIL_SENDER, EmailNotifier, LogNotifier, NOTIFIER, SesEmailSender } from "./notifier";
import { NoticeService } from "./notice.service";
import { PrivacyController } from "./privacy.controller";
import { PrivacyProcessor, PrivacyScheduler } from "./privacy.processor";
import { RetentionService } from "./retention.service";
import { SupabaseAdminService } from "./supabase-admin.service";
import { SweeperService } from "./sweeper.service";

@Module({
  imports: [BullModule.registerQueue({ name: PRIVACY_QUEUE })],
  controllers: [PrivacyController],
  providers: [
    AuditService,
    RetentionService,
    SweeperService,
    NoticeService,
    DeletionService,
    SupabaseAdminService,
    PrivacyScheduler,
    PrivacyProcessor,
    SesEmailSender,
    { provide: EMAIL_SENDER, useExisting: SesEmailSender },
    LogNotifier,
    EmailNotifier,
    // письма идут, только если заданы отправитель (MAIL_FROM) и ключ Supabase для поиска адреса; иначе лог
    {
      provide: NOTIFIER,
      useFactory: (cfg: AppConfig, supabase: SupabaseAdminService, email: EmailNotifier, log: LogNotifier) => (cfg.MAIL_FROM && supabase.configured ? email : log),
      inject: [APP_CONFIG, SupabaseAdminService, EmailNotifier, LogNotifier],
    },
  ],
  exports: [AuditService, RetentionService, SweeperService, NoticeService, DeletionService, NOTIFIER],
})
export class PrivacyModule {}
