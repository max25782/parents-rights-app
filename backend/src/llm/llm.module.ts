import { Global, Module } from "@nestjs/common";
import { AgentRunService } from "./agent-run.service";
import { BedrockLlmService } from "./bedrock-llm.service";
import { LLM } from "./llm.port";

/** Единый клиент модели для всех агентов. В тестах подменяется токеном LLM. */
@Global()
@Module({
  providers: [AgentRunService, BedrockLlmService, { provide: LLM, useExisting: BedrockLlmService }],
  exports: [LLM, AgentRunService, BedrockLlmService],
})
export class LlmModule {}
