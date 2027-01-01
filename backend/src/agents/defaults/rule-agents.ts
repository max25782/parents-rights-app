import { Injectable } from "@nestjs/common";
import { FACTS } from "../../knowledge/fact-catalog";
import type { InterviewerAgent, Intent, RouterAgent } from "../contracts";
import { extractFactsRules } from "./fact-parser";

/** Маршрутизатор на правилах. Работает без модели; LLM-маршрутизатор подменяется токеном ROUTER. */
@Injectable()
export class RuleRouter implements RouterAgent {
  async route({ text, expecting }: { text: string; step: string; expecting: string[] }): Promise<Intent> {
    const t = text.toLowerCase();
    if (/отказ|обжалов|апелляц|возражен|оспорить|ועדת ערר|דחו/.test(t)) return "appeal";
    if (/лекарств|таблетк|дозировк|чем лечить|какой врач|поставьте диагноз|это опасно/.test(t)) return "out_of_scope";
    if (/что (мне )?положено|какие (есть )?(права|пособия|льготы)|на что (я )?имею право|что (мы )?можем получить/.test(t)) return "rights_question";
    if (expecting.length === 0 && t.length <= 30 && !/\d/.test(t) && /^(привет|здравствуй|добрый (день|вечер|утро)|спасибо|пока|благодарю|hi|hello|hey)[.! ]*$/.test(t)) return "smalltalk";
    // конкретный вопрос (не ответ на наш вопрос): уходит к эксперту; ответы на вопросы интервью оркестратор всё равно отправит в интервью
    if (expecting.length === 0 && (/\?\s*$/.test(text.trim()) || /^(как(ая|ой|ие|ое)?|сколько|можно ли|есть ли|нужно ли|положен[аоы]?|где|когда|почему|зачем|что делать)(?![а-яё])/.test(t)) && t.length >= 12) return "rights_question";
    return "interview";
  }
}

/** Интервьюер без модели: вопросы из каталога, факты из правил. */
@Injectable()
export class RuleInterviewer implements InterviewerAgent {
  async extract(input: { userText: string; expecting: string[]; facts: Record<string, unknown> }) {
    return extractFactsRules(input.userText, input.expecting);
  }
  async ask({ fact, childName }: { fact: string; facts: Record<string, unknown>; childName?: string }) {
    const question = FACTS[fact]?.questionHe ?? "ספרו בבקשה עוד על הילד.";
    if (fact === "diagnosis" && childName) return `איזו אבחנה אצל ${childName}? למשל: הפרעת קשב, אוטיזם, עיכוב התפתחותי.`;
    return question;
  }
}
