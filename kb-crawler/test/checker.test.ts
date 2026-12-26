import { describe, expect, it } from "vitest";
import { evidenceFromMaterials, runChecker } from "../src/agents/checker";
import { MockLlm } from "../src/extract/llm";

describe("checker", () => {
  it("передаёт ответ и доказательства, не передаёт ничего лишнего", async () => {
    const llm = new MockLlm(() => ({ verdict: "reject", issue: "wrong_number", problems: JSON.stringify([{ claim: "33%", issue: "wrong_number", explanation: "в базе 66%" }]), caveatRu: "" }));
    const r = await runChecker(llm, { answerRu: "скидка 33%", evidence: [{ slug: "a", jurisdiction: "beer-sheva", facts: ["2 ребёнка: 66%"] }] });
    expect(r.verdict).toBe("reject");
    expect(r.problems).toHaveLength(1);
    expect(llm.calls[0].user).toContain("скидка 33%");
    expect(llm.calls[0].user).toContain("[a | beer-sheva]");
    expect(llm.calls[0].user).not.toContain("ВОПРОС");
  });
  it("материалы эксперта превращаются в доказательства по строкам", () => {
    const ev = evidenceFromMaterials([{ slug: "a", jurisdiction: "haifa", nameHe: "x", sourceUrl: "u", checkedAt: "2026-11-01", text: "[карточка]\nהנחה 33%\n\n[цитаты]\nציטוט" }]);
    expect(ev[0].facts).toContain("הנחה 33%");
    expect(ev[0].facts).toContain("данные проверены: 2026-11-01");
  });
});

import { BedrockLlm } from "../src/extract/llm";

describe("BedrockLlm: подстройка под модель", () => {
  it("снижает maxTokens и убирает temperature по тексту ошибки", async () => {
    const llm = new BedrockLlm("x") as any;
    let calls = 0;
    llm.call = async () => {
      calls++;
      if (calls === 1) throw new Error("The maximum tokens you requested exceeds the model limit of 10000.");
      if (calls === 2) throw new Error("This model doesn't support the temperature field.");
      return { ok: true };
    };
    expect(await llm.extractStructured({})).toEqual({ ok: true });
    expect(llm.maxTokens).toBe(10000);
    expect(llm.noTemperature).toBe(true);
  });
});

import { runCheckers, withNumberCheck } from "../src/agents/checker";

describe("checker: страховка кодом и пара моделей", () => {
  const ok = { verdict: "approve" as const, issue: "none" as const, problems: [], caveatRu: "" };
  it("число из ответа, которого нет в доказательствах, превращает approve в reject", () => {
    const ev = [{ slug: "a", facts: ["33%-90% (до 100 кв. м)", "не более 90%"] }];
    expect(withNumberCheck(ok, "33% + 33% = 66%", ev).verdict).toBe("reject");
    expect(withNumberCheck(ok, "от 33% до 90% на 100 кв. м", ev).verdict).toBe("approve");
  });
  it("пара: самый строгий вердикт", async () => {
    const a = new MockLlm(() => ({ ...ok }));
    const b = new MockLlm(() => ({ verdict: "reject", issue: "wrong_city", problems: [{ claim: "x", issue: "wrong_city", explanation: "y" }], caveatRu: "" }));
    const r = await runCheckers([a, b], { answerRu: "ответ", evidence: [{ slug: "s", facts: ["f"] }] });
    expect(r.verdict).toBe("reject");
    expect(r.problems).toHaveLength(1);
  });
  it("object вместо массива в problems принимается", async () => {
    const l = new MockLlm(() => ({ verdict: "reject", issue: "other", problems: { claim: "x", issue: "other", explanation: "y" }, caveatRu: "" }));
    const r = await runChecker(l, { answerRu: "ответ", evidence: [{ slug: "s", facts: ["f"] }] });
    expect(r.problems).toHaveLength(1);
  });
});
