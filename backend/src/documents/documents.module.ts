import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { PrivacyModule } from "../privacy/privacy.module";
import { DOCUMENTS_QUEUE } from "../queue/queue.constants";
import { AgentsModule } from "../agents/agents.module";
import { KnowledgeModule } from "../knowledge/knowledge.module";
import { DocumentFieldsService } from "./document-fields.service";
import { DocumentProcessor } from "./document.processor";
import { DocumentsController } from "./documents.controller";
import { DocumentsService } from "./documents.service";
import { DocumentFollowupService } from "./document-followup.service";

@Module({
  imports: [AgentsModule, KnowledgeModule, PrivacyModule, BullModule.registerQueue({ name: DOCUMENTS_QUEUE })],
  controllers: [DocumentsController],
  providers: [DocumentsService, DocumentFieldsService, DocumentFollowupService, DocumentProcessor],
  exports: [DocumentsService],
})
export class DocumentsModule {}
