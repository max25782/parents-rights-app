import { evalNode, UNKNOWN, varsIn, verdictOf } from "./criteria";

const under18 = { "<": [{ var: "child_age_years" }, 18] };
const adhd = { "==": [{ var: "diagnosis" }, "adhd"] };

describe("criteria (три значения)", () => {
  it("сравнивает числа и строки", () => {
    expect(evalNode(under18, { child_age_years: 8 })).toBe(true);
    expect(evalNode(under18, { child_age_years: 18 })).toBe(false);
    expect(evalNode(adhd, { diagnosis: "autism" })).toBe(false);
    expect(evalNode(adhd, { diagnosis: "adhd" })).toBe(true);
  });
  it("правило по диагнозу срабатывает, если диагноз есть в списке, и не складывает льготы", () => {
    const ptsd = { "==": [{ var: "diagnosis" }, "ptsd"] };
    const facts = { diagnosis: "adhd", diagnoses: ["adhd", "ptsd"] };
    expect(evalNode(adhd, facts)).toBe(true);
    expect(evalNode(ptsd, facts)).toBe(true);
    expect(evalNode({ "==": [{ var: "diagnosis" }, "autism"] }, facts)).toBe(false);
    expect(verdictOf(ptsd, facts)).toEqual({ verdict: "likely", missing: [] });
    expect(verdictOf(adhd, {})).toEqual({ verdict: "unknown", missing: ["diagnosis"] });
  });

  it("нет факта = UNKNOWN, а не false", () => {
    expect(evalNode(under18, {})).toBe(UNKNOWN);
    expect(evalNode(under18, { child_age_years: null })).toBe(UNKNOWN);
  });

  it("and: точное «нет» перевешивает неизвестное", () => {
    expect(evalNode({ and: [under18, adhd] }, { child_age_years: 20 })).toBe(false);
    expect(evalNode({ and: [under18, adhd] }, { child_age_years: 8 })).toBe(UNKNOWN);
    expect(evalNode({ and: [under18, adhd] }, { child_age_years: 8, diagnosis: "adhd" })).toBe(true);
  });

  it("or: точное «да» перевешивает неизвестное", () => {
    expect(evalNode({ or: [under18, adhd] }, { diagnosis: "adhd" })).toBe(true);
    expect(evalNode({ or: [under18, adhd] }, { diagnosis: "autism" })).toBe(UNKNOWN);
    expect(evalNode({ or: [under18, adhd] }, { child_age_years: 30, diagnosis: "autism" })).toBe(false);
  });

  it("in и !", () => {
    const inList = { in: [{ var: "diagnosis" }, ["adhd", "autism"]] };
    expect(evalNode(inList, { diagnosis: "autism" })).toBe(true);
    expect(evalNode({ "!": [inList] }, { diagnosis: "autism" })).toBe(false);
    expect(evalNode({ "!": [inList] }, {})).toBe(UNKNOWN);
  });

  it("неизвестный оператор — ошибка, а не молчаливое «положено»", () => {
    expect(() => evalNode({ eval: ["1"] }, {})).toThrow();
  });

  it("varsIn находит все факты", () => {
    expect([...varsIn({ and: [under18, adhd] })].sort()).toEqual(["child_age_years", "diagnosis"]);
  });

  it("verdictOf: пустые критерии = unknown, missing перечислены", () => {
    expect(verdictOf({}, { child_age_years: 5 })).toEqual({ verdict: "unknown", missing: [] });
    expect(verdictOf({ and: [under18, adhd] }, { child_age_years: 8 })).toEqual({ verdict: "unknown", missing: ["diagnosis"] });
    expect(verdictOf({ and: [under18, adhd] }, { child_age_years: 8, diagnosis: "adhd" })).toEqual({ verdict: "likely", missing: [] });
    expect(verdictOf(under18, { child_age_years: 40 })).toEqual({ verdict: "unlikely", missing: [] });
  });
});
