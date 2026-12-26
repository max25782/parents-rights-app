import type { LlmClient } from "../extract/llm";
import { evidenceFromMaterials, runCheckers, type CheckResult } from "./checker";
import { runExpert, type ExpertResult, type Material } from "./expert";

export const FAIL_CLOSED_RU =
  "Не могу подтвердить ответ по материалам базы. Чтобы не ввести вас в заблуждение, лучше уточнить в Битуах Леуми или в вашем муниципалитете.";

export interface PipelineResult {
  /** что показываем родителю */
  finalRu: string;
  status: "answered" | "needs_info" | "no_data" | "out_of_scope" | "fail_closed";
  expert: ExpertResult;
  verdicts: CheckResult[];
  revised: boolean;
}

/**
 * эксперт -> проверяющий -> (reject: один пересмотр с замечаниями) -> проверяющий -> иначе fail closed.
 * needs_caveat: оговорка проверяющего добавляется к ответу. Непроверенное родителю не показывается.
 */
export async function answerChecked(
  expertLlm: LlmClient,
  checkers: LlmClient[],
  question: string,
  profile: Record<string, unknown>,
  materials: Material[],
  first?: ExpertResult,
): Promise<PipelineResult> {
  let expert = first ?? (await runExpert(expertLlm, question, profile, materials));
  const verdicts: CheckResult[] = [];
  const needsCheck = (e: ExpertResult) => e.answer.status === "answered" || e.answer.status === "needs_info";
  if (!needsCheck(expert)) return { finalRu: expert.answer.answerRu, status: expert.answer.status, expert, verdicts, revised: false };

  const check = async (e: ExpertResult) => runCheckers(checkers, { answerRu: e.answer.answerRu, evidence: evidenceFromMaterials(materials), question, profile });
  let v = await check(expert);
  verdicts.push(v);
  let revised = false;
  if (v.verdict === "reject") {
    revised = true;
    const problems = v.problems.map((p) => `[${p.issue}] ${p.claim}: ${p.explanation}`);
    expert = await runExpert(expertLlm, question, profile, materials, { previousAnswerRu: expert.answer.answerRu, problems });
    if (!needsCheck(expert)) return { finalRu: FAIL_CLOSED_RU, status: "fail_closed", expert, verdicts, revised };
    v = await check(expert);
    verdicts.push(v);
  }
  if (v.verdict === "reject") return { finalRu: FAIL_CLOSED_RU, status: "fail_closed", expert, verdicts, revised };
  const caveat = v.verdict === "needs_caveat" && v.caveatRu ? `\n\n⚠️ ${v.caveatRu}` : "";
  return { finalRu: expert.answer.answerRu + caveat, status: expert.answer.status as "answered" | "needs_info", expert, verdicts, revised };
}
