import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module";
import { KnowledgeModule } from "../knowledge/knowledge.module";
import { RightsController } from "./rights.controller";
import { RightsService } from "./rights.service";

@Module({ imports: [AgentsModule, KnowledgeModule], controllers: [RightsController], providers: [RightsService] })
export class RightsModule {}
