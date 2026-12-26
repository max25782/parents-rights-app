import { buildMaterialCard, splitSections, titleOfUrl } from "./sections";

const ev = (page: string, anchor: string) => ({ url: `https://x.test/a/${page}.aspx`, anchor, quote: "q" });
const many = (n: number, page: string, anchor: string, what: string) =>
  Array.from({ length: n }, (_, i) => ({ text: `${what} ${page} תנאי מספר ${i} `.repeat(9), evidence: ev(page, anchor) }));

function bigData() {
  return {
    nameHe: "קצבה גדולה",
    summary: { text: "תיאור של דף הפגים", evidence: ev("pagot", "a-pagot") },
    amounts: [
      { label: "ילד פג", value: "1,943 ש\"ח", evidence: ev("pagot", "a-pagot") },
      { label: "ילד עם אוטיזם", value: "3,820 ש\"ח", evidence: ev("autism", "a-autism") },
    ],
    eligibility: [...many(12, "pagot", "a-pagot", "פג"), ...many(12, "autism", "a-autism", "אוטיזם"), ...many(12, "cp", "a-cp", "שיתוק")],
    requiredDocuments: [],
    howToApply: [{ kind: "online", text: "הגשה מקוונת", evidence: ev("tahalich", "a-t") }],
    deadlines: [],
  };
}

describe("buildMaterialCard", () => {
  it("малая льгота отдаётся как прежняя карточка", () => {
    const d = { nameHe: "ארנונה", amounts: [{ label: "הנחה", value: "33%" }], eligibility: [{ text: "תנאי", evidence: ev("p", "a") }] };
    expect(buildMaterialCard(d)).toContain("הנחה: 33%");
  });
  it("большая: найденная тема подробно, ставки из других тем коротко, остальные темы списком", () => {
    const t = buildMaterialCard(bigData(), ["a-autism"]);
    expect(t).toContain("— autism");
    expect(t).toContain("אוטיזם");
    expect(t).toContain('3,820 ש"ח');
    expect(t).toContain('1,943 ש"ח'); // общий список ставок
    expect(t).not.toContain("תנאי מספר 0 פג");
    expect(t).toMatch(/נושאים נוספים במאגר.*pagot.*cp/);
    expect(t).not.toContain("תיאור של דף הפגים"); // summary с другой страницы
    expect(t.length).toBeLessThanOrEqual(7000);
  });
  it("без найденной темы: нет случайных страниц, есть общие ставки и список тем", () => {
    const t = buildMaterialCard(bigData(), []);
    expect(t).toContain('3,820 ש"ח');
    expect(t).not.toContain("— cp");
    expect(t).toContain("נושאים נוספים במאגר");
  });
  it("не падает на мусоре в данных", () => {
    expect(() => buildMaterialCard({ nameHe: "x", eligibility: "строка", amounts: [null, 3] } as never)).not.toThrow();
  });
});

describe("splitSections", () => {
  it("группирует по странице источника", () => {
    const s = splitSections(bigData());
    expect(s.map((x) => x.title).sort()).toEqual(["autism", "cp", "pagot", "tahalich"]);
    expect([...s.find((x) => x.title === "autism")!.anchors]).toEqual(["a-autism"]);
  });
  it("название темы из адреса, в том числе из ивритского", () => {
    expect(titleOfUrl("https://b.gov.il/Pages/%d7%aa%d7%a0%d7%90%d7%99.aspx?x=1")).toBe("תנאי");
  });
});
