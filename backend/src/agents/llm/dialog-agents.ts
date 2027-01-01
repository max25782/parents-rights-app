import { Inject, Injectable, Logger } from "@nestjs/common";
import { z } from "zod";
import { ASKABLE, FACTS } from "../../knowledge/fact-catalog";
import { LLM, type LlmPort } from "../../llm/llm.port";
import type { Intent, InterviewerAgent, RouterAgent } from "../contracts";
import { RuleInterviewer, RuleRouter } from "../defaults/rule-agents";
import { lookupSettlement } from "../defaults/settlements";
import { arr } from "./schemas";

const INTENTS = ["interview", "rights_question", "appeal", "clarify", "smalltalk", "out_of_scope"] as const;
const RouteResult = z.object({ intent: z.enum(INTENTS) });
const ExtractResult = z.object({
  facts: arr(z.object({ key: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) })).describe("Факты, которые родитель назвал в этом сообщении"),
  dontKnow: z.boolean().describe("Родитель говорит, что не знает или не хочет отвечать на заданный вопрос"),
});
const Say = z.object({ text: z.string().min(1).max(900) });

const tail = (h: { role: string; content: string }[]) => h.slice(-6).map((m) => `${m.role === "USER" ? "Родитель" : "Помощник"}: ${m.content.slice(0, 300)}`).join("\n");
const questionOf = (fact?: string) => (fact && FACTS[fact]?.questionRu) || "нет, вопрос сейчас не задан";

/** Маршрутизатор на малой модели (Haiku): видит контекст, понимает русский, иврит и разговорную речь. Упал или не настроен: правила. */
@Injectable()
export class DialogRouter implements RouterAgent {
  readonly understandsContext = true;
  private readonly log = new Logger(DialogRouter.name);
  constructor(@Inject(LLM) private readonly llm: LlmPort, private readonly rules: RuleRouter) {}

  async route(input: { text: string; step: string; expecting: string[]; history?: { role: string; content: string }[] }): Promise<Intent> {
    if (!this.llm.modelsFor("router").length) return this.rules.route(input);
    try {
      const r = await this.llm.structured({
        agent: "router",
        toolName: "route",
        schema: RouteResult,
        system: [
          "Ты маршрутизатор диалога помощника для родителей детей с особыми потребностями в Израиле. Определи, чем является ПОСЛЕДНЕЕ сообщение родителя. Сообщение может быть на русском, иврите или английском.",
          "interview: ответ на наш вопрос или рассказ о ребёнке и семье (возраст, диагноз, процент инвалидности, город, доход и т.п.).",
          "rights_question: родитель спрашивает про конкретные права, пособия, льготы, суммы, сроки, как подать заявку.",
          "appeal: отказ, обжалование, ответ на письмо об отказе.",
          "clarify: родитель спрашивает про сам разговор или прикреплённый документ, про смысл слова или нашего вопроса, зачем мы это спрашиваем, как всё работает.",
          "smalltalk: приветствие, благодарность, прощание.",
          "out_of_scope: медицинский совет, лекарства, диагностика, юридическая консультация не про права.",
          "Если сообщение отвечает на наш вопрос, это interview, даже когда оно короткое («да», «нет», «50%», название города).",
        ].join("\n"),
        user: `Наш последний вопрос родителю: ${questionOf(input.expecting[0])}\n\nПоследние сообщения:\n${tail(input.history ?? [])}\n\nПОСЛЕДНЕЕ сообщение родителя:\n${input.text.slice(0, 600)}`,
      });
      return r.intent;
    } catch (e) {
      this.log.warn(`LLM-роутер недоступен, правила: ${(e as Error).message}`);
      return this.rules.route(input);
    }
  }
}

/** Числа и суммы в свободной речи собеседника недопустимы: сроки, суммы и проценты бывают только из базы с проверкой. */
export const RISKY_IN_SMALLTALK = /₪|ש["״]ח|шекел|\d{2,}\s*%|%\s*\d|\d{3,}/i;

@Injectable()
export class DialogInterviewer implements InterviewerAgent {
  private readonly log = new Logger(DialogInterviewer.name);
  constructor(@Inject(LLM) private readonly llm: LlmPort, private readonly rules: RuleInterviewer) {}

  private get on() {
    return this.llm.modelsFor("interviewer").length > 0;
  }

  async extract(input: { userText: string; expecting: string[]; facts: Record<string, unknown> }) {
    const base = await this.rules.extract(input);
    if (!this.on) return base;
    try {
      const catalog = ASKABLE.map((k) => `${k} (${FACTS[k].type}${FACTS[k].min !== undefined ? `, ${FACTS[k].min}..${FACTS[k].max}` : ""}): ${FACTS[k].questionRu}`).join("\n");
      const r = await this.llm.structured({
        agent: "interviewer",
        toolName: "extract_facts",
        schema: ExtractResult,
        system: [
          "Достань из сообщения родителя факты о ребёнке и семье. Сообщение может быть на русском, иврите или английском.",
          "Допустимые ключи и типы:\n" + catalog,
          "diagnosis: один из кодов adhd, autism, developmental_delay, learning_disability, epilepsy, cerebral_palsy, down_syndrome, other.",
          "residence: только если наш вопрос был про город, и только код из справочника (haifa, tel-aviv, beer-sheva, karnei-shomron и другие известные города). Не выдумывай город и не записывай город в другие поля.",
          "Имя ребёнка не является фактом каталога и сюда не возвращается. Название города никогда не является именем ребёнка и не является диагнозом.",
          "bool-факты: true или false. Значения писать только те, что родитель назвал прямо; ничего не додумывай. Если родитель отвечает «да»/«нет» на наш вопрос, это значение факта из нашего вопроса.",
          "Если сообщение не содержит фактов (это вопрос или болтовня), верни пустой список.",
        ].join("\n"),
        user: `Наш вопрос родителю: ${questionOf(input.expecting[0])}\nИзвестные факты: ${JSON.stringify(input.facts)}\n\nСообщение родителя:\n${input.userText.slice(0, 600)}`,
      });
      const fromModel = Object.fromEntries(r.facts.filter((f) => ASKABLE.includes(f.key)).map((f) => [f.key, f.value]));
      // город моделью не принимаем: его подтверждает только справочник в правилах, и только как ответ на вопрос о городе
      delete fromModel.residence;
      if (typeof fromModel.diagnosis === "string" && /[\u0590-\u05FF]/.test(fromModel.diagnosis)) delete fromModel.diagnosis;
      if (input.expecting[0] === "residence" || lookupSettlement(input.userText)) delete fromModel.diagnosis;
      const facts = { ...fromModel, ...base.facts };
      const skipped = base.skipped.length || !r.dontKnow || !input.expecting[0] ? base.skipped : [input.expecting[0]];
      return base.childName ? { facts, skipped, childName: base.childName } : { facts, skipped };
    } catch (e) {
      this.log.warn(`LLM-интервьюер недоступен, правила: ${(e as Error).message}`);
      return base;
    }
  }

  async ask(input: { fact: string; facts: Record<string, unknown>; lastUserText?: string; childName?: string; city?: string }): Promise<string> {
    const canonical = await this.rules.ask(input);
    if (!this.on) return canonical;
    try {
      const r = await this.llm.structured({
        agent: "interviewer",
        toolName: "ask",
        schema: Say,
        system: [
          "Ты дружелюбный помощник для родителей детей с особыми потребностями. Задай родителю ОДИН короткий вопрос по смыслу образца. Пиши на языке последнего сообщения родителя (иврит или русский; по умолчанию иврит).",
          "Без сведений о льготах, суммах и сроках. Не задавай других вопросов.",
          "Имя ребёнка бери только из поля «имя ребёнка». Город никогда не подставляй как имя ребёнка и не обращайся к ребёнку по названию города.",
        ].join("\n"),
        user: `Образец вопроса: ${canonical}\nИмя ребёнка: ${input.childName || "неизвестно"}\nГород (это не имя): ${input.city || "неизвестен"}\nПоследнее сообщение родителя: ${(input.lastUserText ?? "").slice(0, 300)}`,
      });
      const text = r.text.length <= 400 && !RISKY_IN_SMALLTALK.test(r.text) ? r.text : canonical;
      if (input.city && text.includes(input.city) && input.fact !== "residence") return canonical;
      return text;
    } catch {
      return canonical;
    }
  }

  async converse(input: { userText: string; history: { role: string; content: string }[]; pendingFact?: string; facts: Record<string, unknown>; intent: Intent }): Promise<string> {
    if (!this.on) throw new Error("модель не подключена");
    const r = await this.llm.structured({
      agent: "interviewer",
      toolName: "converse",
      schema: Say,
      system: [
        "Ты тёплый и внимательный помощник для родителей детей с особыми потребностями в Израиле. Ответь на последнее сообщение родителя своими словами, по существу того, что он спросил или сказал. Язык ответа тот же, что в сообщении родителя (иврит или русский; по умолчанию иврит).",
        "Объясняй простыми словами: что ты делаешь, зачем задаёшь вопросы, что значит термин, как устроен разговор. 1 to 4 предложения, без списков.",
        "Строго запрещено: называть суммы, проценты, сроки, условия права на конкретные льготы, давать медицинские или юридические советы, обещать результат. Про конкретные права скажи, что ответишь на это отдельно по данным из базы с проверкой.",
        "Если спрашивают про прикреплённый документ: ты не читаешь его содержимое в чате; поля из документа появляются на экране документов, и родитель сам подтверждает их. Не выдумывай, что в документе.",
        "Вопроса родителю в конце не задавай: его добавит система.",
      ].join("\n"),
      user: `Наш незавершённый вопрос родителю: ${questionOf(input.pendingFact)}\nИзвестные факты: ${JSON.stringify(input.facts)}\n\nПоследние сообщения:\n${tail(input.history)}\n\nПОСЛЕДНЕЕ сообщение родителя:\n${input.userText.slice(0, 600)}`,
    });
    if (RISKY_IN_SMALLTALK.test(r.text)) throw new Error("в свободном ответе цифры или суммы: отброшено");
    return r.text;
  }
}
