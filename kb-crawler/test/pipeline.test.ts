import { describe, expect, it } from "vitest";
import { answerChecked, FAIL_CLOSED_RU } from "../src/agents/pipeline";
import { MockLlm } from "../src/extract/llm";
import type { Material } from "../src/agents/expert";

const mat: Material[] = [{ slug: "a", jurisdiction: "haifa", nameHe: "הנחה", sourceUrl: "u", checkedAt: "2026-11-01", text: "הנחה של 33% בארנונה (לשטח) עד 100 מ״ר" }];
const claims = [{ text: "33%", slug: "a", quoteHe: "הנחה של 33% בארנונה; עד 100 מ״ר" }]; // скобки и ';' не мешают
const expertLlm = (texts: string[]) => {
  let i = 0;
  return new MockLlm(() => ({ status: "answered", answerRu: texts[Math.min(i++, texts.length - 1)], claims, missingInfo: [] }));
};
const checker = (verdicts: string[]) => {
  let i = 0;
  return new MockLlm(() => {
    const v = verdicts[Math.min(i++, verdicts.length - 1)];
    return { verdict: v, issue: v === "approve" ? "none" : "other", problems: v === "reject" ? [{ claim: "x", issue: "other", explanation: "y" }] : [], caveatRu: v === "needs_caveat" ? "проверьте год" : "" };
  });
};

describe("пайплайн эксперт -> проверяющий", () => {
  it("approve: показываем ответ", async () => {
    const r = await answerChecked(expertLlm(["скидка 33%"]), [checker(["approve"])], "q", {}, mat);
    expect(r.status).toBe("answered");
    expect(r.finalRu).toBe("скидка 33%");
    expect(r.revised).toBe(false);
  });
  it("reject, затем исправленный ответ одобрен", async () => {
    const r = await answerChecked(expertLlm(["скидка 33% и 66%", "скидка до 33%"]), [checker(["reject", "approve"])], "q", {}, mat);
    expect(r.revised).toBe(true);
    expect(r.finalRu).toBe("скидка до 33%");
  });
  it("два reject: fail closed, плохой текст не показывается", async () => {
    const r = await answerChecked(expertLlm(["плохо", "всё ещё плохо"]), [checker(["reject"])], "q", {}, mat);
    expect(r.status).toBe("fail_closed");
    expect(r.finalRu).toBe(FAIL_CLOSED_RU);
  });
  it("needs_caveat: оговорка добавляется", async () => {
    const r = await answerChecked(expertLlm(["скидка 33%"]), [checker(["needs_caveat"])], "q", {}, mat);
    expect(r.finalRu).toContain("проверьте год");
  });
});
