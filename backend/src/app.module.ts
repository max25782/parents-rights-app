import { Module } from "@nestjs/common";
import { AgentsModule } from "./agents/agents.module";
import { AppealsModule } from "./appeals/appeals.module";
import { AuthModule } from "./auth/auth.module";
import { ChildrenModule } from "./children/children.module";
import { ConfigModule } from "./config/config.module";
import { ConversationsModule } from "./conversations/conversations.module";
import { DocumentsModule } from "./documents/documents.module";
import { HealthController } from "./health/health.controller";
import { KnowledgeModule } from "./knowledge/knowledge.module";
import { LlmModule } from "./llm/llm.module";
import { MailModule } from "./mail/mail.module";
import { OverviewModule } from "./overview/overview.module";
import { PrivacyModule } from "./privacy/privacy.module";
import { QueueModule } from "./queue/queue.module";
import { RdsModule } from "./rds/rds.module";
import { RemindersModule } from "./reminders/reminders.module";
import { RightsModule } from "./rights/rights.module";
import { StorageModule } from "./storage/storage.module";

@Module({
  imports: [
    ConfigModule,
    QueueModule,
    RdsModule,
    LlmModule,
    StorageModule,
    MailModule,
    AuthModule,
    KnowledgeModule,
    AgentsModule,
    PrivacyModule,
    DocumentsModule,
    ConversationsModule,
    ChildrenModule,
    RightsModule,
    AppealsModule,
    RemindersModule,
    OverviewModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
