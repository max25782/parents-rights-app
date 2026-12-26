import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module";
import { PrivacyModule } from "../privacy/privacy.module";
import { ConversationsController } from "./conversations.controller";
import { ConversationsService } from "./conversations.service";

@Module({
  imports: [AgentsModule, PrivacyModule],
  controllers: [ConversationsController],
  providers: [ConversationsService],
})
export class ConversationsModule {}
