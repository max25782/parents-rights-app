import { Module } from "@nestjs/common";
import { BedrockQueryEmbedder, QUERY_EMBEDDER } from "./embedder";
import { KbPrismaService } from "./kb-prisma.service";
import { KnowledgeController } from "./knowledge.controller";
import { KnowledgeService } from "./knowledge.service";
import { KbRetriever, RETRIEVER } from "./retriever";

@Module({
  controllers: [KnowledgeController],
  providers: [
    KbPrismaService,
    KnowledgeService,
    { provide: QUERY_EMBEDDER, useClass: BedrockQueryEmbedder },
    KbRetriever,
    { provide: RETRIEVER, useExisting: KbRetriever },
  ],
  exports: [KnowledgeService, KbPrismaService, RETRIEVER],
})
export class KnowledgeModule {}
