import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module";
import { DocumentsModule } from "../documents/documents.module";
import { PrivacyModule } from "../privacy/privacy.module";
import { ChildrenController } from "./children.controller";
import { ChildrenService } from "./children.service";

@Module({ imports: [PrivacyModule, AgentsModule, DocumentsModule], controllers: [ChildrenController], providers: [ChildrenService], exports: [ChildrenService] })
export class ChildrenModule {}
