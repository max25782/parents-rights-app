import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module";
import { KnowledgeModule } from "../knowledge/knowledge.module";
import { PrivacyModule } from "../privacy/privacy.module";
import { RemindersModule } from "../reminders/reminders.module";
import { AppealsController } from "./appeals.controller";
import { AppealsService } from "./appeals.service";

@Module({ imports: [AgentsModule, KnowledgeModule, PrivacyModule, RemindersModule], controllers: [AppealsController], providers: [AppealsService] })
export class AppealsModule {}
