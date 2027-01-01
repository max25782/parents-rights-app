import type { z } from "zod";
import type { AgentName } from "../agents/contracts";

export const LLM = Symbol("LLM");

export interface StructuredCall<T> {
  agent: AgentName;
  system: string;
  user: string;
  toolName: string;
  schema: z.ZodType<T>;
  /** для учёта вызовов; содержимого в журнал не пишется */
  conversationId?: string;
}

export interface ToolDef {
  name: string;
  description: string;
  schema: z.ZodType<unknown>;
  /** выполняет инструмент и возвращает текст для модели; ошибка превращается в текст ошибки */
  run(input: unknown): Promise<string>;
}

export interface ToolLoopCall<T> {
  agent: AgentName;
  system: string;
  user: string;
  tools: ToolDef[];
  /** завершающий инструмент: его вызов = итоговый результат агента */
  finalTool: { name: string; schema: z.ZodType<T> };
  /** сколько раундов инструментов допустимо до принудительного завершения */
  maxSteps: number;
  conversationId?: string;
}

/** Единая точка вызова модели для всех агентов: модель выбирается по имени агента, расход токенов пишется в AgentRun. */
export interface LlmPort {
  structured<T>(call: StructuredCall<T>): Promise<T>;
  /** вызов конкретной модели из списка modelsFor (проверяющий с несколькими моделями) */
  structuredWith<T>(model: string, call: StructuredCall<T>): Promise<T>;
  /** какая модель (модели) настроена агенту; пусто = агент не подключён */
  modelsFor(agent: AgentName): string[];
  /** агент с инструментами: модель сама решает, что искать и открыть, до finalTool. Нет метода = только разовый structured. */
  toolLoop?<T>(call: ToolLoopCall<T>): Promise<T>;
}
