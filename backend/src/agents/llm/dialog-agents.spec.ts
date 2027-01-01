import { RuleInterviewer, RuleRouter } from "../defaults/rule-agents";
import { DialogInterviewer, DialogRouter, RISKY_IN_SMALLTALK } from "./dialog-agents";

type Call = { agent: string; user: string };
function fakeLlm(answer: (c: Call & { toolName: string }) => unknown, models: string[] = ["haiku"]) {
  const calls: (Call & { toolName: string })[] = [];
  return {
    calls,
    modelsFor: () => models,
    structured: async (c: { agent: string; user: string; toolName: string; schema: { parse(x: unknown): unknown } }) => {
      calls.push(c);
      return c.schema.parse(answer(c));
    },
    structuredWith: async () => {
      throw new Error("не используется");
    },
  };
}

describe("DialogRouter", () => {
  it("без модели работает по правилам", async () => {
    const llm = fakeLlm(() => ({ intent: "clarify" }), []);
    const r = await new DialogRouter(llm as never, new RuleRouter()).route({ text: "привет", step: "interview", expecting: [] });
    expect(r).toBe("smalltalk");
    expect(llm.calls).toHaveLength(0);
  });
  it("с моделью берёт её решение и передаёт ей наш последний вопрос", async () => {
    const llm = fakeLlm(() => ({ intent: "clarify" }));
    const r = await new DialogRouter(llm as never, new RuleRouter()).route({ text: "מה זה מסמך הזה", step: "interview", expecting: ["residence"] });
    expect(r).toBe("clarify");
    expect(llm.calls[0].user).toContain("В каком городе вы живёте?");
  });
  it("модель упала: правила", async () => {
    const llm = { modelsFor: () => ["haiku"], structured: async () => { throw new Error("boom"); }, structuredWith: async () => { throw new Error("x"); } };
    expect(await new DialogRouter(llm as never, new RuleRouter()).route({ text: "привет", step: "interview", expecting: [] })).toBe("smalltalk");
  });
});

describe("DialogInterviewer", () => {
  const mk = (llm: unknown) => new DialogInterviewer(llm as never, new RuleInterviewer());
  it("факты от модели дополняют правила, правила сильнее", async () => {
    const llm = fakeLlm(() => ({ facts: [{ key: "needs_constant_supervision", value: false }, { key: "child_age_years", value: 99 }, { key: "evil", value: 1 }], dontKnow: false }));
    const r = await mk(llm).extract({ userText: "ребёнку 8 лет, присмотр не нужен", expecting: ["needs_constant_supervision"], facts: {} });
    expect(r.facts.child_age_years).toBe(8);
    expect(r.facts.needs_constant_supervision).toBe(false);
    expect(r.facts.evil).toBeUndefined();
  });
  it("converse отдаёт ответ модели", async () => {
    const llm = fakeLlm(() => ({ text: "Это письмо из Битуах Леуми. Я его содержимое здесь не читаю: поля подтверждаются на экране «Документы»." }));
    const text = await mk(llm).converse({ userText: "מה זה מסמך הזה", history: [], pendingFact: "residence", facts: {}, intent: "clarify" });
    expect(text).toContain("Документы");
  });
  it("converse отбрасывает ответ с суммой или процентом", async () => {
    const llm = fakeLlm(() => ({ text: "Вам положено 1 943 ₪ в месяц." }));
    await expect(mk(llm).converse({ userText: "сколько?", history: [], facts: {}, intent: "clarify" })).rejects.toThrow();
    expect(RISKY_IN_SMALLTALK.test("скидка 90% на арнону")).toBe(true);
    expect(RISKY_IN_SMALLTALK.test("Я задаю вопросы, чтобы подобрать права.")).toBe(false);
  });
  it("город из справочника не становится диагнозом, даже если модель так решила", async () => {
    const llm = fakeLlm(() => ({ facts: [{ key: "diagnosis", value: "other" }, { key: "residence", value: "karnei-shomron" }], dontKnow: false }));
    const r = await mk(llm).extract({ userText: "קרני שומרון", expecting: ["residence"], facts: {} });
    expect(r.facts.residence).toBe("karnei-shomron");
    expect(r.facts.diagnosis).toBeUndefined();
    expect(r.childName).toBeUndefined();
  });
  it("ask: формулировка модели, но с цифрами откат к образцу", async () => {
    const sample = await new RuleInterviewer().ask({ fact: "residence", facts: {} });
    const ok = await mk(fakeLlm(() => ({ text: "באיזו עיר אתם גרים, בבקשה?" }))).ask({ fact: "residence", facts: {} });
    expect(ok).toBe("באיזו עיר אתם גרים, בבקשה?");
    const bad = await mk(fakeLlm(() => ({ text: "אתם מקבלים 1,500 ₪?" }))).ask({ fact: "residence", facts: {} });
    expect(bad).toBe(sample);
  });
});
