import { Inject, Injectable } from "@nestjs/common";
import { LLM, type LlmPort } from "../../llm/llm.port";
import { AgentNotConnectedError, type CheckerAgent, type CheckVerdict, type Evidence, type FamilyProfile } from "../contracts";
import { numbersMissingFrom } from "./numbers";
import { CHECKER_SYSTEM } from "./prompts";
import { CheckResult } from "./schemas";

const RANK = { approve: 0, needs_caveat: 1, reject: 2 } as const;

/** Страховка кодом: число в ответе, которого нет в доказательствах, делает вердикт reject независимо от модели. */
export function withNumberCheck(res: CheckResult, answerRu: string, evidence: Evidence[], context: string[] = []): CheckResult {
  const missing = numbersMissingFrom(answerRu, [...evidence.flatMap((e) => e.facts), ...context]);
  if (!missing.length || res.verdict === "reject") return res;
  return {
    ...res,
    verdict: "reject",
    issue: "wrong_number",
    problems: [...res.problems, { claimId: "", claim: missing.join(", "), issue: "wrong_number", explanation: `числа нет в доказательствах (проверка кодом): ${missing.join(", ")}` }],
  };
}

/** Несколько проверяющих: самый строгий вердикт, проблемы и оговорки объединяются. */
export function strictest(all: CheckResult[]): CheckResult {
  const worst = all.reduce((a, b) => (RANK[b.verdict] > RANK[a.verdict] ? b : a));
  return { ...worst, problems: all.flatMap((r) => r.problems).filter((p) => p.issue !== "none"), caveatRu: [...new Set(all.map((r) => r.caveatRu).filter(Boolean))].join(" ") };
}

/**
 * Проверяющий: независимая модель получает ответ и доказательства (не рассуждения эксперта).
 * MODEL_CHECKER: одна модель (рекомендуется Opus 4.6) или несколько через запятую (берётся самый строгий вердикт).
 * Плюс проверка чисел кодом: цифра, которой нет в доказательствах, даёт reject независимо от модели.
 */
@Injectable()
export class LlmChecker implements CheckerAgent {
  constructor(@Inject(LLM) private readonly llm: LlmPort) {}

  async check(input: { answerRu: string; evidence: Evidence[]; question?: string; profile?: FamilyProfile; claims?: { id: string; text: string; quoteHe: string }[] }): Promise<CheckVerdict> {
    const models = this.llm.modelsFor("checker");
    if (!models.length) throw new AgentNotConnectedError("checker");
    const user = [
      input.question ? `ВОПРОС РОДИТЕЛЯ: ${input.question}` : "",
      input.profile ? `ПРОФИЛЬ: ${JSON.stringify({ ...input.profile.facts, city: input.profile.residence ?? null })}` : "",
      `ОТВЕТ ДЛЯ ПРОВЕРКИ:\n${input.answerRu}`,
      input.claims?.length ? `CLAIMS (снимай утверждение только по id):\n${input.claims.map((claim) => `${claim.id}: ${claim.text} | ${claim.quoteHe}`).join("\n")}` : "",
      `ДОКАЗАТЕЛЬСТВА:`,
      ...input.evidence.map((e) => `[${e.slug}${e.jurisdiction ? ` | ${e.jurisdiction}` : ""}]\n${e.facts.map((f) => `- ${f}`).join("\n")}${e.yearKnown === false ? "\n- (в источнике для этих сумм и порогов год или период не указан)" : ""}`),
    ].filter(Boolean).join("\n\n");

    const results = await Promise.all(models.map((m) => this.one(m, user)));
    const merged = strictest(results);
    return withNumberCheck(merged, input.answerRu, input.evidence, [input.question ?? "", JSON.stringify(input.profile?.facts ?? {})]);
  }

  private async one(model: string, user: string): Promise<CheckResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.llm.structuredWith(model, { agent: "checker", system: CHECKER_SYSTEM, user, toolName: "save_verdict", schema: CheckResult });
      } catch (e) {
        if (attempt >= 1) throw e; // одна повторная попытка: модель иногда нарушает форму ответа
      }
    }
  }
}
