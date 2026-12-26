import { Injectable } from "@nestjs/common";
import { KnowledgeService, type BenefitAssessment } from "../../knowledge/knowledge.service";
import type { ExpertOutput, FamilyProfile, RightsExpertAgent } from "../contracts";
import { FACTS } from "../../knowledge/fact-catalog";

type Item = Record<string, unknown>;
const items = (v: unknown): Item[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Item[]) : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * Эксперт без модели: собирает ответ из утверждённой базы знаний. Каждая строка берётся из данных льготы как есть,
 * поэтому проверяющий ему не нужен (origin = deterministic). LLM-эксперт даёт связные ответы на любые вопросы,
 * но обязан пройти проверяющего. Этот вариант остаётся запасным, пока модель не подключена или проверка недоступна.
 */
@Injectable()
export class DeterministicRightsExpert implements RightsExpertAgent {
  constructor(private readonly knowledge: KnowledgeService) {}

  async answer({ profile }: { question: string; profile: FamilyProfile }): Promise<ExpertOutput> {
    const assessed = await this.knowledge.assess(profile.facts, profile.residence);
    const likely = assessed.filter((a) => a.verdict === "likely");
    const unknown = assessed.filter((a) => a.verdict === "unknown");
    const missing = [...new Set(unknown.flatMap((a) => a.missingFacts))].filter((k) => FACTS[k]?.questionRu);

    if (likely.length === 0) {
      return {
        status: missing.length ? "needs_info" : "no_data",
        answerRu: missing.length
          ? "לפי מה שסיפרתם, אני עדיין לא רואה הטבות שמתאימות בוודאות. כדי לדייק, צריך לענות על עוד כמה שאלות."
          : "במאגר אין הטבות שמתאימות לנתונים שלכם. זה לא אומר שאין זכויות: עדיף לבדוק בביטוח הלאומי או בעירייה.",
        missingInfo: missing,
        evidence: [],
        sources: [],
        origin: "deterministic",
      };
    }
    const lines = likely.slice(0, 8).map((a) => this.describe(a));
    const answerRu = [
      "לפי המאגר, כנראה מתאים:",
      ...lines,
      unknown.length ? `\nעוד ${unknown.length} הטבות תלויות בנתונים שעדיין חסרים. ענו על השאלות, ואדייק.` : "",
    ]
      .filter(Boolean)
      .join("\n");
    return {
      status: missing.length ? "needs_info" : "answered",
      answerRu,
      missingInfo: missing,
      evidence: [],
      sources: likely.flatMap((a) => a.sources.slice(0, 1).map((s) => ({ slug: a.slug, url: s.url, quote: s.quote }))),
      origin: "deterministic",
    };
  }

  private describe(a: BenefitAssessment): string {
    const name = a.nameHe || a.nameRu || a.slug;
    const parts = [`• ${name}`];
    const amount = items(a.data.amounts)[0];
    if (amount) parts.push(`  סכום: ${str(amount.label)} ${str(amount.value)}${str(amount.asOf) ? ` (${str(amount.asOf)})` : ""}`.trim());
    const how = items(a.data.howToApply)[0];
    if (how) parts.push(`  איך מגישים: ${str(how.text)}${str(how.url) ? ` ${str(how.url)}` : ""}`.trim());
    const dead = items(a.data.deadlines)[0];
    if (dead) parts.push(`  מועד: ${str(dead.text)}`);
    if (a.sources[0]?.url) parts.push(`  מקור: ${a.sources[0].url}`);
    return parts.join("\n");
  }
}
