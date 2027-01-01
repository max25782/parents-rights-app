import { z } from "zod";
import { KnowledgeService } from "../../knowledge/knowledge.service";
import { fuseRanks, type Hit, type Retriever } from "../../knowledge/retriever";
import type { LlmPort, StructuredCall } from "../../llm/llm.port";
import type { AgentName, FamilyProfile } from "../contracts";
import { AgentNotConnectedError } from "../contracts";
import { answerChecked } from "../pipeline";
import { LlmChecker, strictest, withNumberCheck } from "./llm-checker";
import { LlmRightsExpert, searchQuery, verifyClaims, type Material } from "./llm-expert";
import { CheckResult, ExpertAnswer } from "./schemas";
import { SmartRightsExpert } from "./smart-expert";

const CARD = "הנחה בארנונה להורים\nסכומים: הנחה: עד 33% (2026)\nתנאי זכאות: הילד מקבל גמלת ילד נכה";
const material: Material = { slug: "arnona", jurisdiction: "national", nameHe: "הנחה בארנונה", sourceUrl: "https://x.test", checkedAt: "2026-11-28", text: `[карточка]\n${CARD}` };
const profile: FamilyProfile = { facts: {}, residence: "haifa", childId: null };

type Script = (call: StructuredCall<unknown>) => unknown;
class FakeLlm implements LlmPort {
  calls: { agent: AgentName; model?: string; user: string }[] = [];
  constructor(public models: Partial<Record<AgentName, string[]>>, private script: Script) {}
  modelsFor(a: AgentName) { return this.models[a] ?? []; }
  async structured<T>(call: StructuredCall<T>): Promise<T> { return this.structuredWith(this.modelsFor(call.agent)[0], call); }
  async structuredWith<T>(model: string, call: StructuredCall<T>): Promise<T> {
    this.calls.push({ agent: call.agent, model, user: call.user });
    return (call.schema as z.ZodType<T>).parse(this.script(call as StructuredCall<unknown>));
  }
}
const retriever: Retriever = { retrieve: async (): Promise<Hit[]> => [{ slug: "arnona", jurisdiction: "national", nameHe: "הנחה בארנונה", anchor: "card", score: 1, content: CARD }] };
const knowledge = {
  getBySlug: async (slug: string) =>
    slug === "arnona"
      ? { slug, nameHe: "הנחה בארנונה", nameRu: null, provider: null, jurisdiction: "national", version: 1, verdict: "unknown", missingFacts: [], data: { nameHe: "הנחה בארנונה", checkedAt: "2026-11-28", amounts: [{ label: "הנחה", value: "עד 33%", asOf: "2026" }], eligibility: [{ text: "הילד מקבל גמלת ילד נכה" }] }, sources: [{ url: "https://x.test", anchor: "a", quote: "הנחה בארנונה עד 33%" }] }
      : null,
} as unknown as KnowledgeService;
const answered = (answerRu: string, quoteHe = "עד 33%") => ({ status: "answered", answerRu, claims: [{ text: "до 33%", slug: "arnona", quoteHe }], missingInfo: [] });
const approve = { verdict: "approve", issue: "none", problems: [], caveatRu: "" };
const reject = { verdict: "reject", issue: "unsupported_claim", problems: [{ claimId: "c1", claim: "c", issue: "unsupported_claim", explanation: "нет в материалах" }], caveatRu: "" };

describe("схемы для Bedrock", () => {
  it("превращаются в JSON Schema (иначе вызов инструмента у модели не соберётся)", () => {
    for (const schema of [ExpertAnswer, CheckResult]) {
      const j = z.toJSONSchema(schema) as { type: string; properties: Record<string, unknown> };
      expect(j.type).toBe("object");
      expect(Object.keys(j.properties).length).toBeGreaterThan(3);
    }
  });
});

describe("verifyClaims", () => {
  it("цитата без огласовок, скобок и кавычек засчитывается, выдуманная снимается", () => {
    const { kept, dropped } = verifyClaims(
      [
        { text: "a", slug: "arnona", quoteHe: "הנחה: עד 33% (2026)" },
        { text: "b", slug: "arnona", quoteHe: "הנחה של 90 אחוז לכולם" },
      ],
      [material],
    );
    expect(kept).toHaveLength(1);
    expect(dropped).toHaveLength(1);
  });
});

describe("LlmRightsExpert", () => {
  it("ответ с подтверждённой цитатой: answered, origin=llm, доказательства = материалы", async () => {
    const llm = new FakeLlm({ expert: ["m"] }, () => answered("Скидка до 33%."));
    const out = await new LlmRightsExpert(llm, retriever, knowledge).answer({ question: "арнона?", profile });
    expect(out.status).toBe("answered");
    expect(out.origin).toBe("llm");
    expect(out.checkedAt).toBe("2026-11-28");
    expect(out.evidence[0].slug).toBe("arnona");
    expect(out.sources[0].url).toBe("https://x.test");
  });
  it("выдуманная цитата: утверждение снято, ответ превращается в no_data, без доказательств", async () => {
    const llm = new FakeLlm({ expert: ["m"] }, () => answered("Скидка 90%.", "הנחה של 90 אחוז לכולם"));
    const out = await new LlmRightsExpert(llm, retriever, knowledge).answer({ question: "арнона?", profile });
    expect(out.status).toBe("no_data");
    expect(out.answerRu).toContain("В базе нет данных");
    expect(out.answerRu).not.toContain("90");
    expect(out.evidence).toEqual([]);
  });
  it("ответ без утверждений: одна повторная попытка", async () => {
    let n = 0;
    const llm = new FakeLlm({ expert: ["m"] }, () => (++n === 1 ? { status: "answered", answerRu: "x", claims: [], missingInfo: [] } : answered("Скидка до 33%.")));
    const out = await new LlmRightsExpert(llm, retriever, knowledge).answer({ question: "q", profile });
    expect(out.status).toBe("answered");
    expect(n).toBe(2);
  });
  it("модель вернула массив утверждений строкой: разбирается", async () => {
    const llm = new FakeLlm({ expert: ["m"] }, () => ({ ...answered("Скидка до 33%."), claims: JSON.stringify([{ text: "t", slug: "arnona", quoteHe: "עד 33%" }]) }));
    expect((await new LlmRightsExpert(llm, retriever, knowledge).answer({ question: "q", profile })).status).toBe("answered");
  });
  it("замечания проверяющего попадают в запрос на пересмотр", async () => {
    const llm = new FakeLlm({ expert: ["m"] }, () => answered("Скидка до 33%."));
    await new LlmRightsExpert(llm, retriever, knowledge).answer({ question: "q", profile, revision: { previousAnswerRu: "старый", problems: ["[wrong_number] 66%"] } });
    expect(llm.calls[0].user).toContain("ОТКЛОНЁН ПРОВЕРЯЮЩИМ");
    expect(llm.calls[0].user).toContain("[wrong_number] 66%");
  });
});

describe("LlmChecker", () => {
  const evidence = [{ slug: "arnona", facts: ["הנחה: עד 33% (2026)", "данные проверены: 2026-11-28"] }];
  it("без модели не подключён", async () => {
    await expect(new LlmChecker(new FakeLlm({}, () => approve)).check({ answerRu: "x", evidence })).rejects.toBeInstanceOf(AgentNotConnectedError);
  });
  it("число, которого нет в доказательствах, даёт reject даже при approve модели", async () => {
    const checker = new LlmChecker(new FakeLlm({ checker: ["m"] }, () => approve));
    const v = await checker.check({ answerRu: "Скидка до 66%.", evidence });
    expect(v.verdict).toBe("reject");
    expect(v.issue).toBe("wrong_number");
  });
  it("число из доказательств проходит; из профиля и вопроса тоже", async () => {
    const checker = new LlmChecker(new FakeLlm({ checker: ["m"] }, () => approve));
    expect((await checker.check({ answerRu: "До 33% (проверено: 2026-11-28).", evidence })).verdict).toBe("approve");
    expect((await checker.check({ answerRu: "Для 2 детей и дохода 7000 ₪.", evidence, question: "доход 7000", profile: { facts: { children_count: 2 }, childId: null } })).verdict).toBe("approve");
  });
  it("несколько моделей: берётся самый строгий вердикт, каждая вызывается", async () => {
    const calls: string[] = [];
    const llm2 = new FakeLlm({ checker: ["a", "b"] }, () => approve);
    const orig = llm2.structuredWith.bind(llm2);
    llm2.structuredWith = (async (m: string, c: StructuredCall<unknown>) => (calls.push(m), m === "b" ? CheckResult.parse(reject) : orig(m, c))) as never;
    const v = await new LlmChecker(llm2).check({ answerRu: "Скидка.", evidence });
    expect(calls.sort()).toEqual(["a", "b"]);
    expect(v.verdict).toBe("reject");
  });
  it("strictest / withNumberCheck: чистые функции", () => {
    expect(strictest([CheckResult.parse(approve), CheckResult.parse(reject)]).verdict).toBe("reject");
    expect(withNumberCheck(CheckResult.parse(approve), "До 33%", evidence).verdict).toBe("approve");
  });
});

describe("эксперт + проверяющий в конвейере", () => {
  const mk = (script: Script, models = { expert: ["m"], checker: ["c"] }) => {
    const llm = new FakeLlm(models, script);
    return { llm, expert: new LlmRightsExpert(llm, retriever, knowledge), checker: new LlmChecker(llm) };
  };
  it("одобрено: ответ идёт родителю", async () => {
    const { expert, checker } = mk((c) => (c.agent === "expert" ? answered("Скидка до 33%.") : approve));
    const r = await answerChecked(expert, checker, { question: "арнона?", profile });
    expect(r.status).toBe("answered");
    expect(r.text).toContain("до 33%");
    expect(r.text).toContain("עד 33%");
    expect(r.text).toContain("https://x.test");
  });
  it("отклонено, после пересмотра одобрено", async () => {
    let experts = 0;
    let checks = 0;
    const { expert, checker } = mk((c) => {
      if (c.agent !== "expert") return ++checks === 1 ? reject : approve;
      experts += 1;
      return experts === 1
        ? { status: "answered", answerRu: "Скидка до 66%.", claims: [{ text: "до 66%", slug: "arnona", quoteHe: "עד 33%" }], missingInfo: [] }
        : answered("Скидка до 33%.");
    });
    const r = await answerChecked(expert, checker, { question: "q", profile });
    expect(r.revised).toBe(true);
    expect(r.text).toContain("33%");
    expect(r.text).not.toContain("66");
  });
  it("число вне доказательств отклоняется кодом, после двух попыток fail closed", async () => {
    const { expert, checker } = mk((c) => (c.agent === "expert" ? { status: "answered", answerRu: "Скидка до 66%.", claims: [{ text: "до 66%", slug: "arnona", quoteHe: "עד 33%" }], missingInfo: [] } : approve));
    const r = await answerChecked(expert, checker, { question: "q", profile });
    expect(r.status).toBe("fail_closed");
    expect(r.text).not.toContain("66");
  });
  it("черновик с отклонённым утверждением не показывает это утверждение", async () => {
    const { expert, checker } = mk((c) => (c.agent === "expert"
      ? { status: "answered", answerRu: "Скидка до 33%. И ещё бесплатный проезд.", claims: [{ text: "до 33%", slug: "arnona", quoteHe: "עד 33%" }, { text: "бесплатный проезд", slug: "arnona", quoteHe: "נסיעה חינם לכולם" }], missingInfo: [] }
      : approve));
    const r = await answerChecked(expert, checker, { question: "q", profile });
    expect(r.text).toContain("до 33%");
    expect(r.text).not.toContain("бесплатный проезд");
    expect(r.text).not.toContain("И ещё");
  });
  it("если ни одно утверждение не прошло, родителю уходит сообщение о непроверенных данных", async () => {
    const { expert, checker } = mk((c) => (c.agent === "expert" ? answered("Скидка 90%.", "הנחה של 90 אחוז לכולם") : approve));
    const r = await answerChecked(expert, checker, { question: "q", profile });
    expect(r.status).toBe("no_data");
    expect(r.text).toContain("В базе нет данных");
    expect(r.text).not.toContain("90");
  });
  it("проверяющий упал или не подключён: fail closed, а не непроверенный ответ", async () => {
    const down = mk((c) => { if (c.agent === "checker") throw new Error("Too many tokens per day"); return answered("Скидка до 33%."); });
    expect((await answerChecked(down.expert, down.checker, { question: "q", profile })).status).toBe("fail_closed");
    const none = mk((c) => answered("Скидка до 33%."), { expert: ["m"], checker: [] as string[] });
    expect((await answerChecked(none.expert, none.checker, { question: "q", profile })).status).toBe("fail_closed");
  });
  it("needs_caveat: оговорка добавляется", async () => {
    const { expert, checker } = mk((c) => (c.agent === "expert" ? answered("Скидка до 33%.") : { verdict: "needs_caveat", issue: "missing_caveat", problems: [], caveatRu: "Ставка действует с 2026 года." }));
    const r = await answerChecked(expert, checker, { question: "q", profile });
    expect(r.text).toContain("⚠️ Ставка действует с 2026 года.");
  });
});

describe("SmartRightsExpert", () => {
  const det = { answer: async () => ({ status: "answered", answerRu: "КОД", missingInfo: [], evidence: [], sources: [], origin: "deterministic" }) };
  const mdl = { answer: async () => ({ status: "answered", answerRu: "МОДЕЛЬ", missingInfo: [], evidence: [], sources: [], origin: "llm" }) };
  const pick = async (models: Partial<Record<AgentName, string[]>>, question: string) =>
    (await new SmartRightsExpert(new FakeLlm(models, () => ({})), det as never, mdl as never).answer({ question, profile })).answerRu;
  it("нет моделей или нет проверяющего: ответ кодом", async () => {
    expect(await pick({}, "какая скидка на арнону?")).toBe("КОД");
    expect(await pick({ expert: ["m"] }, "какая скидка на арнону?")).toBe("КОД");
  });
  it("конкретный вопрос при обеих моделях идёт к модели, общий обзор прав считает код", async () => {
    const models = { expert: ["m"], checker: ["c"] };
    expect(await pick(models, "какая скидка на арнону в Хайфе?")).toBe("МОДЕЛЬ");
    expect(await pick(models, "Что мне положено?")).toBe("КОД");
  });
});

describe("поиск по всем диагнозам", () => {
  const hit = (slug: string): Hit => ({ slug, jurisdiction: "national", nameHe: slug, anchor: "card", score: 1, content: slug });
  it("ADHD и PTSD оба попадают в запросы, право только второго диагноза находится, повтор не дублируется", async () => {
    const queries: string[] = [];
    const multi: Retriever = {
      retrieve: async (question) => {
        queries.push(question);
        if (question.includes("ptsd")) return [hit("ptsd-right"), hit("shared")];
        if (question.includes("adhd")) return [hit("adhd-right"), hit("shared")];
        return [hit("shared")];
      },
    };
    const kb = {
      getBySlug: async (slug: string) => ({
        slug,
        nameHe: slug,
        nameRu: null,
        provider: null,
        jurisdiction: "national",
        version: 1,
        verdict: "unknown",
        missingFacts: [],
        data: { nameHe: slug, checkedAt: "2026-11-28" },
        sources: [{ url: `https://x.test/${slug}`, anchor: "a", quote: slug }],
      }),
    } as unknown as KnowledgeService;
    const llm = new FakeLlm({ expert: ["m"] }, (call) => {
      expect(call.user).toContain("ptsd-right");
      expect(call.user).toContain("adhd-right");
      expect(call.user.match(/slug=shared/g)?.length).toBe(1);
      return { status: "answered", answerRu: "draft", claims: [{ text: "право", slug: "shared", quoteHe: "shared" }], missingInfo: [] };
    });
    const profileBoth: FamilyProfile = { facts: { diagnosis: "adhd", diagnoses: ["adhd", "ptsd"] }, residence: "haifa", childId: null };
    const out = await new LlmRightsExpert(llm, multi, kb).answer({ question: "что положено?", profile: profileBoth });
    expect(queries.some((q) => q.includes("adhd"))).toBe(true);
    expect(queries.some((q) => q.includes("ptsd"))).toBe(true);
    expect(out.status).toBe("answered");
    expect(out.answerRu).toContain("право");
    expect(out.answerRu).not.toContain("draft");
  });
  it("PTSD из профиля попадает в поисковую подсказку", () => {
    expect(searchQuery("что положено?", { facts: { diagnosis: "ptsd", diagnoses: ["ptsd"] }, childId: null })).toContain("PTSD");
  });
  it("пустой диагноз не выдумывается и не ломает поиск", async () => {
    const queries: string[] = [];
    const one: Retriever = { retrieve: async (question) => (queries.push(question), [{ slug: "arnona", jurisdiction: "national", nameHe: "הנחה בארנונה", anchor: "card", score: 1, content: CARD }]) };
    const llm = new FakeLlm({ expert: ["m"] }, () => answered("Скидка до 33%."));
    const out = await new LlmRightsExpert(llm, one, knowledge).answer({ question: "арнона?", profile: { facts: {}, childId: null } });
    expect(queries).toEqual(["арнона?"]);
    expect(out.status).toBe("answered");
  });
});

describe("fuseRanks", () => {
  const h = (slug: string, score = 0.5): Hit => ({ slug, jurisdiction: "national", nameHe: slug, anchor: "card", score, content: "" });
  it("льгота, высокая в обоих списках, обходит ту, что лидирует лишь в одном", () => {
    expect(fuseRanks([[h("a"), h("b")], [h("c"), h("b")]]).map((x) => x.slug)[0]).toBe("b");
  });
});

import { buildCard } from "../../knowledge/card";
describe("buildCard", () => {
  it("не падает на данных не в форме списка", () => {
    const d = { nameHe: "x", summary: "строка", amounts: "сумма", howToApply: { text: "объект" }, eligibility: null, deadlines: [1, null, "срок"] } as never;
    const c = buildCard(d);
    expect(c).toContain("x");
    expect(c).toContain("срок");
  });
});

import { verdictOfVersion } from "../../knowledge/criteria";
describe("verdictOfVersion: условия внутри eligibility", () => {
  const data = { eligibility: [{ criteria: { ">=": [{ var: "disability_percent" }, 60] } }, { criteria: { ">=": [{ var: "disability_percent" }, 90] } }] };
  it("все условия ложны, значит не подходит", () => {
    expect(verdictOfVersion({}, data, { disability_percent: 50 }).verdict).toBe("unlikely");
  });
  it("одно условие выполнено: «положено» не выводим, только «неизвестно»", () => {
    expect(verdictOfVersion({}, data, { disability_percent: 70 }).verdict).toBe("unknown");
  });
  it("фактов нет: неизвестно и просим disability_percent", () => {
    expect(verdictOfVersion({}, data, {})).toEqual({ verdict: "unknown", missing: ["disability_percent"] });
  });
  it("условий нет совсем: неизвестно", () => {
    expect(verdictOfVersion({}, { eligibility: [{ text: "x" }] }, { disability_percent: 50 })).toEqual({ verdict: "unknown", missing: [] });
  });
});
