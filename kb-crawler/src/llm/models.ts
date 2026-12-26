import { BedrockLlm, type LlmClient } from "../extract/llm";

export type AgentName = "extract" | "rewrite" | "expert" | "checker" | "advocate" | "reader" | "interviewer" | "router";

/**
 * Модель каждого агента задаётся своей переменной: MODEL_EXPERT, MODEL_CHECKER, MODEL_ADVOCATE и т.д.
 * Если её нет, берётся общая BEDROCK_EXTRACT_MODEL. Так проверяющего можно сменить одной строкой в .env.
 */
export function modelFor(agent: AgentName): string {
  return process.env[`MODEL_${agent.toUpperCase()}`] || process.env.BEDROCK_EXTRACT_MODEL || "";
}

export function llmFor(agent: AgentName): LlmClient {
  return new BedrockLlm(modelFor(agent));
}

/** MODEL_CHECKER=a,b : несколько моделей через запятую (проверяющий берёт самый строгий вердикт). */
export function llmsFor(agent: AgentName): LlmClient[] {
  return (modelFor(agent) || "").split(",").map((m) => m.trim()).filter(Boolean).map((m) => new BedrockLlm(m));
}
