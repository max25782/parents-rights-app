import type { CheckerAgent, CheckVerdict, DocumentInput, ExpertOutput, FamilyProfile, RightsExpertAgent } from "./contracts";
import { AgentNotConnectedError } from "./contracts";
import { dropRejectedClaims, numberClaims, withVerifiedClaims } from "./verified-answer";

export const FAIL_CLOSED_RU =
  "אני לא יכול לאשר את התשובה לפי חומרי המאגר. כדי לא להטעות, עדיף לבדוק בביטוח הלאומי או בעירייה.";

export interface CheckedAnswer {
  /** что показываем родителю (без стандартной сноски: её добавляет оркестратор) */
  text: string;
  status: ExpertOutput["status"] | "fail_closed";
  output: ExpertOutput | null;
  verdicts: CheckVerdict[];
  revised: boolean;
}

/** approve/needs_caveat с непустым problems считается reject: замечание без отклонения больше не проходит. */
export function normalizeVerdict(verdict: CheckVerdict): CheckVerdict {
  if (verdict.problems.length > 0 && verdict.verdict !== "reject") {
    return { ...verdict, verdict: "reject", issue: verdict.issue === "none" ? "unsupported_claim" : verdict.issue };
  }
  return verdict;
}

/**
 * эксперт -> (если писала модель) проверяющий -> при reject один пересмотр с замечаниями -> проверяющий -> иначе fail closed.
 * Ответ, собранный кодом (deterministic), проверяющему не нужен. Ответ модели без проверки родителю не уходит никогда:
 * если проверяющего нет или он упал, показывается FAIL_CLOSED_RU.
 */
export async function answerChecked(
  expert: RightsExpertAgent,
  checker: CheckerAgent,
  input: { question: string; profile: FamilyProfile; document?: DocumentInput },
): Promise<CheckedAnswer> {
  let out = await expert.answer(input);
  const verdicts: CheckVerdict[] = [];
  if (out.origin === "deterministic" || out.status === "no_data" || out.status === "out_of_scope") {
    return { text: out.answerRu, status: out.status, output: out, verdicts, revised: false };
  }

  out = { ...out, claims: numberClaims(out.claims ?? []) };
  const check = async (o: ExpertOutput): Promise<CheckVerdict | null> => {
    try {
      const claims = numberClaims(o.claims ?? []).map((claim) => ({ id: claim.id, text: claim.text, quoteHe: claim.quoteHe }));
      const raw = await checker.check({ answerRu: o.answerRu, evidence: o.evidence, question: input.question, profile: input.profile, claims });
      return normalizeVerdict(raw);
    } catch (e) {
      if (e instanceof AgentNotConnectedError) return null;
      return null; // упал проверяющий: то же, что нет проверки
    }
  };
  const failed = (o: ExpertOutput | null, revised: boolean): CheckedAnswer => ({ text: FAIL_CLOSED_RU, status: "fail_closed", output: o, verdicts, revised });

  let v = await check(out);
  if (!v) return failed(out, false);
  verdicts.push(v);
  let revised = false;
  if (v.verdict === "reject") {
    revised = true;
    const problems = v.problems.map((p) => `[${p.issue}] ${p.claimId || p.claim}: ${p.explanation}`);
    try {
      out = await expert.answer({ ...input, revision: { previousAnswerRu: out.answerRu, problems } });
    } catch {
      return failed(out, true);
    }
    if (out.status !== "answered" && out.status !== "needs_info") return failed(out, true);
    out = { ...out, claims: numberClaims(out.claims ?? []) };
    v = await check(out);
    if (!v) return failed(out, true);
    verdicts.push(v);
  }
  const numbered = numberClaims(out.claims ?? []);
  const claims = dropRejectedClaims(numbered, v.problems);
  if (!claims.length) return failed(out, revised);
  if (claims.length !== numbered.length) {
    out = withVerifiedClaims(out, claims);
    v = await check(out);
    if (!v) return failed(out, revised);
    verdicts.push(v);
    if (v.verdict === "reject") return failed(out, revised);
  } else if (v.verdict === "reject") {
    return failed(out, revised);
  }
  out = withVerifiedClaims(out, claims);
  const caveat = v.verdict === "needs_caveat" && v.caveatRu ? `\n\n⚠️ ${v.caveatRu}` : "";
  return { text: out.answerRu + caveat, status: out.status, output: out, verdicts, revised };
}
