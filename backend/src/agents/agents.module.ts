import { Module } from "@nestjs/common";
import { KnowledgeModule } from "../knowledge/knowledge.module";
import { AgentOrchestrator } from "./agent-orchestrator";
import { ADVOCATE, CHECKER, DOCUMENT_READER, INTERVIEWER, RIGHTS_EXPERT, ROUTER, TALKER } from "./contracts";
import { DeterministicRightsExpert } from "./defaults/deterministic-expert";
import { LocalPdfReader } from "./defaults/local-pdf-reader";
import { NotConnectedAdvocate } from "./defaults/not-connected";
import { LlmChecker } from "./llm/llm-checker";
import { LlmRightsExpert } from "./llm/llm-expert";
import { LlmTalker } from "./llm/llm-talker";
import { SmartRightsExpert } from "./llm/smart-expert";
import { RuleInterviewer, RuleRouter } from "./defaults/rule-agents";
import { DialogInterviewer, DialogRouter } from "./llm/dialog-agents";

/**
 * Реестр агентов. Каждый агент подключается заменой одной строки: useClass -> твоя реализация контракта из contracts.ts.
 *
 *   router       DialogRouter               -> при MODEL_ROUTER модель (Haiku) с контекстом, иначе правила
 *   interviewer  DialogInterviewer          -> при MODEL_INTERVIEWER модель: факты, вопросы и пояснения своими словами, иначе правила
 *   reader       LocalPdfReader             -> локальное чтение PDF; без tesseract и heb.traineddata остаётся не подключён
 *   expert       SmartRightsExpert          -> LLM-эксперт (RAG + цитаты) при MODEL_EXPERT и MODEL_CHECKER; иначе ответ кодом из базы
 *   checker      LlmChecker                 -> проверяющий на MODEL_CHECKER (без модели: не подключён)
 *   advocate     NotConnectedAdvocate       -> адвокат (черновики обжалований)
 *   talker       LlmTalker                  -> единственный голос для родителя: озвучивает проверенную справку эксперта (MODEL_TALKER, иначе модель эксперта)
 *
 * Ответ LLM-эксперта без подключённого проверяющего родителю не показывается (см. pipeline.ts).
 */
@Module({
  imports: [KnowledgeModule],
  providers: [
    AgentOrchestrator,
    DeterministicRightsExpert,
    LlmRightsExpert,
    RuleRouter,
    RuleInterviewer,
    { provide: ROUTER, useClass: DialogRouter },
    { provide: INTERVIEWER, useClass: DialogInterviewer },
    { provide: DOCUMENT_READER, useClass: LocalPdfReader },
    { provide: RIGHTS_EXPERT, useClass: SmartRightsExpert },
    { provide: CHECKER, useClass: LlmChecker },
    { provide: ADVOCATE, useClass: NotConnectedAdvocate },
    { provide: TALKER, useClass: LlmTalker },
  ],
  exports: [AgentOrchestrator, ROUTER, INTERVIEWER, DOCUMENT_READER, RIGHTS_EXPERT, CHECKER, ADVOCATE, TALKER],
})
export class AgentsModule {}
