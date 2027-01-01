import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { PRIVACY_QUEUE } from "../queue/queue.constants";
import { AuditService } from "./audit.service";
import { DeletionService } from "./deletion.service";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { EmailNotifier, LogNotifier, NOTIFIER } from "./notifier";
import { NoticeService } from "./notice.service";
import { PrivacyController } from "./privacy.controller";
import { PrivacyProcessor, PrivacyScheduler } from "./privacy.processor";
import { RetentionService } from "./retention.service";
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
    PrivacyScheduler,
    PrivacyProcessor,
    LogNotifier,
    EmailNotifier,
    // письма идут, только если задан отправитель (MAIL_FROM); иначе лог
    {
      provide: NOTIFIER,
      useFactory: (cfg: AppConfig, email: EmailNotifier, log: LogNotifier) => (cfg.MAIL_FROM ? email : log),
      inject: [APP_CONFIG, EmailNotifier, LogNotifier],
    },
  ],
  exports: [AuditService, RetentionService, SweeperService, NoticeService, DeletionService, NOTIFIER],
})
export class PrivacyModule {}
