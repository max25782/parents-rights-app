import { Inject, Injectable } from "@nestjs/common";
import { diagnosisCodes } from "../../knowledge/fact-catalog";
import { LLM, type LlmPort } from "../../llm/llm.port";
import type { DocumentInput, ExpertOutput, FamilyProfile, RightsExpertAgent } from "../contracts";
import { DeterministicRightsExpert } from "../defaults/deterministic-expert";
import { LlmRightsExpert } from "./llm-expert";

/** Общий вопрос «что мне положено»: лучше всего отвечает код по критериям, без модели. */
const GENERIC = /что (мне |нам )?(положено|полагается)|какие (есть )?(права|пособия|льготы)|на что (я |мы )?(имею|имеем) право|что (мы )?можем получить/i;

/** Общий вопрос, собранный из фактов о семье: по нему retrieval находит нужные карточки. */
export function profileQuestion(p: FamilyProfile): string {
  const f = p.facts;
  const parts: string[] = [];
  if (f.child_age_years !== undefined) parts.push(`ребёнку ${f.child_age_years} лет`);
  const diagnoses = diagnosisCodes(f);
  if (diagnoses.length === 1) parts.push(`диагноз: ${diagnoses[0]}`);
  else if (diagnoses.length > 1) parts.push(`диагнозы: ${diagnoses.join(", ")}`);
  if (f.disability_percent !== undefined) parts.push(`инвалидность ${f.disability_percent}%`);
  if (p.residence) parts.push(`город: ${p.residence}`);
  return `Какие пособия, льготы и права могут быть у семьи (${parts.join(", ") || "ребёнок с особыми потребностями"})?`;
}

/**
 * Выбор эксперта по обстановке. Модель используется, только если заданы и MODEL_EXPERT, и MODEL_CHECKER:
 * ответ модели без проверяющего родителю не показывается, поэтому без него честнее ответить из базы кодом.
 * Конкретные вопросы («какая скидка на арнону в Хайфе») идут к модели, общий обзор прав считает код.
 */
@Injectable()
export class SmartRightsExpert implements RightsExpertAgent {
  constructor(
    @Inject(LLM) private readonly llm: LlmPort,
    private readonly deterministic: DeterministicRightsExpert,
    private readonly modelExpert: LlmRightsExpert,
  ) {}

  async answer(input: { question: string; profile: FamilyProfile; document?: DocumentInput; revision?: { previousAnswerRu: string; problems: string[] } }): Promise<ExpertOutput> {
    const modelReady = this.llm.modelsFor("expert").length > 0 && this.llm.modelsFor("checker").length > 0;
    if (!modelReady) return this.deterministic.answer(input);
    if (GENERIC.test(input.question) && !input.revision && !input.document) {
      const out = await this.deterministic.answer(input);
      if (out.status !== "no_data") return out;
      // по критериям ничего не нашлось (например, критерии в базе ещё не заполнены): ищем по смыслу, ответ всё равно проверит проверяющий
      return this.modelExpert.answer({ ...input, question: profileQuestion(input.profile) });
    }
    return this.modelExpert.answer(input);
  }
}
