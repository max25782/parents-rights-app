import { describe, expect, it } from "vitest";
import { runExpert, type Material } from "../src/agents/expert";
import { MockLlm } from "../src/extract/llm";

const mat: Material[] = [{ slug: "a", jurisdiction: "haifa", nameHe: "הנחה", sourceUrl: "u", checkedAt: "2026-11-01", text: "[карточка]\nהנחה של 90% בארנונה לשטח עד 100 מ״ר" }];
const llm = (claims: { text: string; slug: string; quoteHe: string }[], status = "answered") =>
  new MockLlm(() => ({ status, answerRu: "ответ", claims, missingInfo: [] }));

describe("expert: проверка цитат", () => {
  it("оставляет утверждение с дословной цитатой", async () => {
    const r = await runExpert(llm([{ text: "90%", slug: "a", quoteHe: "הנחה של 90% בארנונה" }]), "q", {}, mat);
    expect(r.answer.status).toBe("answered");
    expect(r.droppedClaims).toHaveLength(0);
  });
  it("снимает выдуманную цитату и без подтверждений превращает ответ в no_data", async () => {
    const r = await runExpert(llm([{ text: "50%", slug: "a", quoteHe: "הנחה של 50% בחשמל" }]), "q", {}, mat);
    expect(r.droppedClaims).toHaveLength(1);
    expect(r.answer.status).toBe("no_data");
    expect(r.answer.answerRu).toMatch(/нет данных/);
  });
  it("no_data без утверждений остаётся как есть", async () => {
    const r = await runExpert(llm([], "no_data"), "q", {}, mat);
    expect(r.answer.status).toBe("no_data");
  });
});

import { unsupportedNumbers } from "../src/agents/expert";

describe("expert: числа и форма ответа", () => {
  it("ловит число, которого нет в материалах (66% = 33%+33%)", () => {
    const m: Material[] = [{ ...mat[0], text: "הנחה 33% ועד 90% (מוגבל ל-100 מ\"ר)" }];
    expect(unsupportedNumbers("33% + 33% = 66% на 100 кв. м, итого не более 90%", [], m)).toEqual(["66%"]);
    expect(unsupportedNumbers("скидка 33%, максимум 90%, площадь 100 кв. м", [], m)).toEqual([]);
  });
  it("принимает claims строкой с JSON", async () => {
    const l = new MockLlm(() => ({ status: "answered", answerRu: "ответ", claims: JSON.stringify([{ text: "90%", slug: "a", quoteHe: "הנחה של 90% בארנונה" }]), missingInfo: "" }));
    const r = await runExpert(l, "q", {}, mat);
    expect(r.answer.claims).toHaveLength(1);
  });
});

import { numbersMissingFrom } from "../src/agents/numbers";
describe("numbersMissingFrom", () => {
  it("разделители тысяч, даты и числа из вопроса не считаются выдуманными", () => {
    const src = ["пособие 3,820 ₪; порог 6,371 ₪; 1 943 ₪", "проверено 2026-11-28", "ребёнку 19 лет"];
    expect(numbersMissingFrom("пособие 3 820 ₪, порог 6 371 ₪, 1 943 ₪. Проверено 28.11.2026. Сыну 19 лет", src)).toEqual([]);
  });
  it("число, которого нет, ловится", () => {
    expect(numbersMissingFrom("скидка 66%", ["33% за ребёнка"])).toEqual(["66%"]);
    expect(numbersMissingFrom("вы получите 5 000 ₪", ["3,820 ₪"])).toEqual(["5000 ₪"]);
  });
});
