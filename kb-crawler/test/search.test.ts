import { describe, expect, it } from "vitest";
import { jurisdictionsFor, scoreCase } from "../src/search/search";

describe("search helpers", () => {
  it("город + национальные, без города только национальные", () => {
    expect(jurisdictionsFor("Haifa")).toEqual(["haifa", "national"]);
    expect(jurisdictionsFor("")).toEqual(["national"]);
    expect(jurisdictionsFor(undefined)).toEqual(["national"]);
  });
  it("оценка попадания", () => {
    expect(scoreCase(["a", "b"], ["a", "b", "c"])).toEqual({ status: "PASS", recall: 1 });
    expect(scoreCase(["a", "b"], ["a"])).toEqual({ status: "PART", recall: 0.5 });
    expect(scoreCase(["a"], ["x"])).toEqual({ status: "MISS", recall: 0 });
    expect(scoreCase([], ["x"]).status).toBe("GAP");
  });
});

import { buildCard } from "../src/search/card";
import { fuseRanks, type Hit } from "../src/search/search";

const h = (slug: string, score: number): Hit => ({ slug, jurisdiction: "national", nameHe: slug, anchor: null, score, content: "" });

describe("card и слияние", () => {
  it("карточка собирает суть, условия и суммы", () => {
    const c = buildCard({ nameHe: "הנחה בארנונה", summary: { text: "הנחה לנכים" }, amounts: [{ label: "שיעור", value: "80%", asOf: "2025" }], eligibility: [{ text: "ילד עם מוגבלות" }] });
    expect(c).toContain("הנחה בארנונה");
    expect(c).toContain("שיעור: 80% (2025)");
    expect(c).toContain("ילד עם מוגבלות");
  });
  it("RRF: льгота, высоко стоящая в обоих списках, обгоняет одиночную", () => {
    const r = fuseRanks([[h("a", 0.9), h("b", 0.8)], [h("b", 0.7), h("c", 0.6)]]);
    expect(r.map((x) => x.slug)).toEqual(["b", "a", "c"]);
  });
});
