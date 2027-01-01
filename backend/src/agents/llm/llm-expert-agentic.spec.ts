import type { KnowledgeService } from "../../knowledge/knowledge.service";
import type { Hit, Retriever } from "../../knowledge/retriever";
import type { LlmPort, StructuredCall, ToolLoopCall } from "../../llm/llm.port";
import type { AgentName, FamilyProfile } from "../contracts";
import { LlmRightsExpert } from "./llm-expert";

const CARD = "הנחה בארנונה להורים\nסכומים: הנחה: עד 33% (2026)\nתנאי זכאות: הילד מקבל גמלת ילד נכה";
const profile: FamilyProfile = { facts: { disability_percent: 50 }, residence: "haifa", childId: null };
const searches: string[] = [];
const retriever: Retriever = {
  retrieve: async (q): Promise<Hit[]> => {
    searches.push(q);
    return [{ slug: "arnona", jurisdiction: "national", nameHe: "הנחה בארנונה", anchor: "card", score: 1, content: CARD }];
  },
};
const knowledge = {
  getBySlug: async (slug: string) =>
    slug === "arnona"
      ? { slug, nameHe: "הנחה בארנונה", nameRu: null, provider: null, jurisdiction: "national", version: 1, verdict: "unknown", missingFacts: [], data: { nameHe: "הנחה בארנונה", checkedAt: "2026-11-28", amounts: [{ label: "הנחה", value: "עד 33%", asOf: "2026" }], eligibility: [{ text: "הילד מקבל גמלת ילד נכה" }] }, sources: [{ url: "https://x.test", anchor: "a", quote: "הנחה בארנונה עד 33%" }] }
      : null,
} as unknown as KnowledgeService;

const final = { status: "answered", answerRu: "Скидка на арнону до 33%.", claims: [{ text: "до 33%", slug: "arnona", quoteHe: "עד 33%" }], missingInfo: [] };

const make = (loop: (call: ToolLoopCall<unknown>) => Promise<unknown>, structuredOut?: unknown) => {
  const llm: LlmPort = {
    modelsFor: (a: AgentName) => (a === "expert" ? ["m"] : []),
    structured: async <T>(c: StructuredCall<T>): Promise<T> => c.schema.parse(structuredOut ?? final),
    structuredWith: async () => {
      throw new Error("не используется");
    },
    toolLoop: (async (call: ToolLoopCall<unknown>) => loop(call)) as LlmPort["toolLoop"],
  };
  return new LlmRightsExpert(llm, retriever, knowledge);
};

describe("эксперт с инструментами", () => {
  beforeEach(() => (searches.length = 0));

  it("первый поиск идёт по вопросу и профилю, цитаты принимаются из того, что вернули инструменты", async () => {
    const expert = make(async (call) => {
      expect(call.user).toContain("ПЕРВЫЙ ПОИСК");
      expect(call.user).toContain("slug=arnona");
      const found = await call.tools[0].run({ query: "ארנונה" });
      expect(found).toContain("slug=arnona");
      const opened = await call.tools[1].run({ slug: "arnona", topic: "нет-такой-темы" });
      expect(opened).toContain("раздела по теме");
      return call.finalTool.schema.parse(final);
    });
    const out = await expert.answer({ question: "מה מגיע לי?", profile });
    expect(out.status).toBe("answered");
    expect(out.sources[0].quote).toBe("עד 33%");
    expect(searches[0]).toContain("קצבת ילד נכה"); // слова из профиля добавлены к общему вопросу
  });

  it("цитата, которой модель не видела, снимается: ответ становится no_data", async () => {
    const expert = make(async (call) => call.finalTool.schema.parse({ ...final, claims: [{ text: "до 90%", slug: "arnona", quoteHe: "עד 90% הנחה בארנונה" }] }));
    const out = await expert.answer({ question: "כמה הנחה?", profile });
    expect(out.status).toBe("no_data");
  });

  it("цикл упал: работает прежний разовый поиск", async () => {
    const expert = make(async () => {
      throw new Error("Bedrock недоступен");
    });
    const out = await expert.answer({ question: "כמה הנחה בארנונה?", profile });
    expect(out.status).toBe("answered");
  });
});

describe("эксперт и документ родителя", () => {
  it("документ идёт материалом со slug=document, цитата из него принимается", async () => {
    const expert = make(async (call) => {
      expect(call.user).toContain("ДОКУМЕНТ РОДИТЕЛЯ");
      return call.finalTool.schema.parse({
        status: "answered",
        answerRu: "Решение временное, до 31.08.2027.",
        claims: [{ text: "50% за частичный надзор", slug: "document", quoteHe: "נקבעו 50% עבור השגחה חלקית" }],
        missingInfo: [],
      });
    });
    const out = await expert.answer({
      question: "объясни документ",
      profile,
      document: { kind: "medical", fields: [{ fieldKey: "decision", value: "temporary", quote: "נקבעו 50% עבור השגחה חלקית" }] },
    });
    expect(out.status).toBe("answered");
    expect(out.sources[0].slug).toBe("document");
    expect(out.evidence.some((e) => e.slug === "document")).toBe(true);
  });
});
