import { letterFieldsOnly } from "./cite-answer";
import type { CheckerAgent, ExpertOutput, RightsExpertAgent } from "./contracts";
import { answerChecked } from "./pipeline";
import { dropRejectedClaims, numberClaims } from "./verified-answer";
import { composeFollowup } from "../documents/document-followup";

const profile = { facts: {}, childId: null };

describe("снятие claims по id", () => {
  it("снимает только claim с указанным id, подстрока текста больше не действует", () => {
    const claims = numberClaims([
      { text: "до 33%", slug: "arnona", quoteHe: "עד 33%" },
      { text: "бесплатный проезд", slug: "arnona", quoteHe: "נסיעה חינם" },
    ]);
    expect(dropRejectedClaims(claims, [{ claimId: "c2" }]).map((claim) => claim.text)).toEqual(["до 33%"]);
    expect(dropRejectedClaims(claims, [{ claimId: "" }]).map((claim) => claim.text)).toEqual(["до 33%", "бесплатный проезд"]);
  });

  it("approve с problems считается reject и после пересмотра закрывает ответ", async () => {
    let checks = 0;
    const expert: RightsExpertAgent = {
      answer: async () => ({
        status: "answered",
        answerRu: "черновик",
        missingInfo: [],
        evidence: [],
        sources: [{ slug: "arnona", url: "https://x.test" }],
        claims: [{ text: "до 33%", slug: "arnona", quoteHe: "עד 33%" }],
        origin: "llm",
      }),
    };
    const checker: CheckerAgent = {
      check: async () => {
        checks += 1;
        return { verdict: "approve", issue: "none", problems: [{ claimId: "c1", claim: "до 33%", issue: "unsupported_claim", explanation: "нет" }], caveatRu: "" };
      },
    };
    const checked = await answerChecked(expert, checker, { question: "q", profile });
    expect(checks).toBe(2);
    expect(checked.status).toBe("fail_closed");
    expect(checked.text).not.toContain("до 33%");
  });
});

describe("рассказчик не подменяет проверенный LLM-ответ", () => {
  it("родителю уходит res.text, даже если рассказчик вернул бы отклонённый claim без новой цифры", async () => {
    const expert: RightsExpertAgent = {
      answer: async (): Promise<ExpertOutput> => ({
        status: "answered",
        answerRu: "черновик модели",
        missingInfo: [],
        evidence: [],
        sources: [{ slug: "arnona", url: "https://x.test" }],
        claims: [{ text: "до 33%", slug: "arnona", quoteHe: "עד 33%" }],
        origin: "llm",
      }),
    };
    const checker: CheckerAgent = { check: async () => ({ verdict: "approve", issue: "none", problems: [], caveatRu: "" }) };
    const checked = await answerChecked(expert, checker, { question: "q", profile });
    const talkerWouldSay = "бесплатный проезд для всех";
    expect(checked.output?.origin).toBe("llm");
    expect(checked.text).toContain("до 33%");
    expect(checked.text).not.toContain(talkerWouldSay);
    expect(checked.text).not.toContain("черновик модели");
  });
});

describe("запасной разбор документа", () => {
  it("при отказе проверяющего остаются только поля письма и проверка у Битуах Леуми", async () => {
    const expert: RightsExpertAgent = {
      answer: async () => ({
        status: "answered",
        answerRu: "Вам положено 9999",
        missingInfo: [],
        evidence: [],
        sources: [],
        claims: [{ text: "Вам положено 9999", slug: "document", quoteHe: "нет такой цитаты" }],
        origin: "llm",
      }),
    };
    const checker: CheckerAgent = { check: async () => ({ verdict: "reject", issue: "unsupported_claim", problems: [{ claimId: "c1", claim: "9999", issue: "unsupported_claim", explanation: "нет" }], caveatRu: "" }) };
    const checked = await answerChecked(expert, checker, { question: "документ", profile, document: { kind: "medical", fields: [{ fieldKey: "disability_percent", value: "50" }] } });
    expect(checked.status).toBe("fail_closed");
    const fallback = letterFieldsOnly([{ fieldKey: "disability_percent", value: "50", quote: "50%" }], "ru");
    expect(fallback).toContain("по вашему письму");
    expect(fallback).toContain("50");
    expect(fallback).toContain("Проверьте у Битуах Леуми");
    expect(fallback).not.toContain("9999");
    expect(fallback).not.toContain("Вам положено");
  });
});

describe("автоответ: сумма льготы только со ссылкой", () => {
  it("сумма без url не попадает в автоответ, подходит только для likely", () => {
    const text = composeFollowup({
      lang: "ru",
      childName: "Daniela",
      documents: [{ id: "1", kind: "medical", status: "NEEDS_REVIEW", failureCode: null, fields: [{ fieldKey: "benefit", value: "מסמך רפואי" }] }],
      benefits: [
        {
          slug: "no-url",
          nameHe: "קצבה",
          nameRu: "Пособие без ссылки",
          provider: "btl",
          jurisdiction: "national",
          version: 1,
          verdict: "likely",
          missingFacts: [],
          data: { amounts: [{ value: "9999 ₪" }] },
          sources: [],
        },
        {
          slug: "unknown",
          nameHe: "הטבה",
          nameRu: "Неясная льгота",
          provider: "btl",
          jurisdiction: "national",
          version: 1,
          verdict: "unknown",
          missingFacts: ["diagnosis"],
          data: { amounts: [{ value: "1111 ₪" }] },
          sources: [{ url: "https://example.test/unknown", anchor: "a", quote: "q" }],
        },
      ],
    });
    expect(text).not.toContain("9999");
    expect(text).not.toContain("1111");
    expect(text).toContain("Пособие без ссылки");
    expect(text).toContain("могут подходить");
    expect(text).toContain("Неясная льгота");
    expect(text).not.toMatch(/Неясная льгота:.*подходит/);
  });
});
