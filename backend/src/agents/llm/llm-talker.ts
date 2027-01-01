import { Inject, Injectable } from "@nestjs/common";
import { LLM, type LlmPort } from "../../llm/llm.port";
import { AgentNotConnectedError, type TalkerAgent, type TalkerInput } from "../contracts";
import { stripSlugs } from "../text-utils";
import { numbersMissingFrom } from "./numbers";
import { TALKER_SYSTEM } from "./prompts";
import { TalkerOut } from "./schemas";

const MAX_CHARS = 1200;

/** Проверка кодом: рассказчик не добавил цифр, которых нет в справке, цитатах, профиле или вопросе; текст не пустой и не раздут. */
export function checkTalk(text: string, input: Pick<TalkerInput, "brief" | "quotesHe" | "facts" | "question" | "history">): string[] {
  const problems: string[] = [];
  const t = text.trim();
  if (!t) problems.push("пустой ответ");
  if (t.length > MAX_CHARS) problems.push(`слишком длинно (${t.length} символов, нужно до 700)`);
  const sources = [input.brief, ...(input.quotesHe ?? []), JSON.stringify(input.facts ?? {}), input.question, ...(input.history ?? []).map((m) => m.content)];
  const missing = numbersMissingFrom(t, sources);
  if (missing.length) problems.push(`числа, которых нет в справке: ${missing.join(", ")}`);
  return problems;
}

const LANG_NAME = { he: "he (иврит)", ru: "ru (русский)" } as const;

/**
 * Рассказчик: единственный голос для родителя. Получает уже проверенную справку и озвучивает её.
 * Модель: MODEL_TALKER (нет значения: модель эксперта). Нет модели: AgentNotConnectedError, оркестратор отдаёт справку как есть.
 * Выдуманное число не проходит: одна повторная попытка с замечаниями, дальше исключение (оркестратор тогда отвечает безопасной фразой).
 */
@Injectable()
export class LlmTalker implements TalkerAgent {
  constructor(@Inject(LLM) private readonly llm: LlmPort) {}

  async speak(input: TalkerInput): Promise<string> {
    if (!this.llm.modelsFor("talker").length) throw new AgentNotConnectedError("talker");
    const base = [
      `ЯЗЫК ОТВЕТА: ${LANG_NAME[input.lang]}`,
      `ПОСЛЕДНЕЕ СООБЩЕНИЕ РОДИТЕЛЯ: ${input.question}`,
      `ЧТО ИЗВЕСТНО О СЕМЬЕ: ${JSON.stringify(input.facts)}`,
      input.history?.length ? `ПРЕДЫДУЩИЕ РЕПЛИКИ:\n${input.history.slice(-4).map((m) => `${m.role === "USER" ? "родитель" : "сервис"}: ${m.content.slice(0, 300)}`).join("\n")}` : "",
      `СТАТУС СПРАВКИ: ${input.status}`,
      `ПРОВЕРЕННАЯ СПРАВКА:\n${input.brief}`,
      input.quotesHe?.length ? `ЦИТАТЫ ИЗ ИСТОЧНИКОВ (иврит; бери отсюда точные названия, адреса, термины):\n${input.quotesHe.slice(0, 8).map((q) => `- ${q.slice(0, 300)}`).join("\n")}` : "",
      input.missingInfo?.length ? `ЧТО УТОЧНИТЬ У РОДИТЕЛЯ (выбери один главный вопрос):\n${input.missingInfo.map((q) => `- ${q}`).join("\n")}` : "",
    ].filter(Boolean).join("\n\n");

    let user = base;
    let last: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await this.llm.structured({ agent: "talker", system: TALKER_SYSTEM, user, toolName: "say", schema: TalkerOut });
      const text = stripSlugs(out.text).trim();
      last = checkTalk(text, input);
      if (!last.length) return text;
      user = `${base}\n\nТВОЙ ПРЕДЫДУЩИЙ ТЕКСТ ОТКЛОНЁН КОДОМ:\n${text}\nПроблемы: ${last.join("; ")}.\nПерепиши: убери всё, чего нет в справке, и сократи.`;
    }
    throw new Error(`рассказчик не прошёл проверку: ${last.join("; ")}`);
  }
}
