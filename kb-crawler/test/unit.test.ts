import { describe, expect, it } from "vitest";
import { RobotsCache } from "../src/crawl/robots";
import { diffJson } from "../src/extract/diff";
import { validateCriteria, type BenefitDraft } from "../src/extract/schema";
import { matchForm, verifyDraft } from "../src/extract/verify";
import { htmlToDoc } from "../src/normalize/html";
import { pdfToDoc } from "../src/normalize/pdf";
import { cleanText } from "../src/normalize/text";
import { fixture, tinyPdf } from "./helpers";

describe("normalize html", () => {
  const doc = htmlToDoc(fixture("benefit.html").toString("utf8"), "https://x.test/benefits/");

  it("берёт заголовок и делит на секции по заголовкам", () => {
    expect(doc.title).toBe("גמלת ילד נכה");
    expect(doc.sections.map((s) => s.heading)).toEqual(["גמלת ילד נכה", "מי זכאי?", "סכומים", "איך מגישים תביעה"]);
  });

  it("не тянет навигацию, футер и скрипты", () => {
    expect(doc.text).not.toContain("תפריט");
    expect(doc.text).not.toContain("כל הזכויות שמורות");
    expect(doc.text).not.toContain("var x");
  });

  it("сохраняет вложенные списки и строки таблиц", () => {
    expect(doc.text).toContain("• ילד מתחת לגיל 18");
    expect(doc.text).toContain("• ADHD אינו מקנה זכאות בפני עצמו");
    expect(doc.text).toContain("גמלה מלאה | 3,000 ש״ח");
  });

  it("собирает ссылки без картинок и якорей", () => {
    expect(doc.links).toContain("https://x.test/benefits/appeal");
    expect(doc.links).toContain("https://x.test/files/form.pdf");
    expect(doc.links.some((l) => l.endsWith(".png"))).toBe(false);
  });

  it("якоря уникальны и стабильны между запусками", () => {
    const again = htmlToDoc(fixture("benefit.html").toString("utf8"), "https://x.test/benefits/");
    expect(again.sections.map((s) => s.anchor)).toEqual(doc.sections.map((s) => s.anchor));
    expect(new Set(doc.sections.map((s) => s.anchor)).size).toBe(doc.sections.length);
  });
});

describe("normalize pdf", () => {
  it("читает текст из PDF", async () => {
    const doc = await pdfToDoc(tinyPdf("Claim form for child allowance, section one and two"), "form.pdf");
    expect(doc.text).toContain("Claim form for child allowance");
    expect(doc.needsOcr).toBe(false);
  });
  it("PDF без текста помечает как требующий OCR", async () => {
    const doc = await pdfToDoc(tinyPdf(""), "scan.pdf");
    expect(doc.needsOcr).toBe(true);
  });
});

describe("cleanText / matchForm", () => {
  it("убирает bidi-метки и схлопывает пробелы", () => {
    expect(cleanText("שלום‏   עולם !")).toBe("שלום עולם !");
  });
  it("игнорирует огласовки, типы кавычек и пробелы", () => {
    expect(matchForm("ש״ח  3,000")).toBe(matchForm('ש"ח 3,000'));
    expect(matchForm("שָׁלוֹם")).toBe(matchForm("שלום"));
  });
});

describe("verifyDraft: цитаты", () => {
  const sections = htmlToDoc(fixture("benefit.html").toString("utf8"), "https://x.test/").sections;
  const anchorOf = (h: string) => sections.find((s) => s.heading === h)!.anchor;

  const base = (): BenefitDraft => ({
    slug: "disabled-child-allowance",
    nameHe: "גמלת ילד נכה",
    eligibility: [{ text: "до 18 лет", evidence: { quote: "ילד מתחת לגיל 18", anchor: anchorOf("מי זכאי?") } }],
    amounts: [{ label: "полное", value: "3,000 ש״ח", evidence: { quote: "גמלה מלאה | 3,000 ש״ח", anchor: anchorOf("סכומים") } }],
    requiredDocuments: [],
    howToApply: [],
    deadlines: [],
  });

  it("настоящие цитаты проходят", () => {
    const r = verifyDraft(base(), sections);
    expect(r.draft?.amounts).toHaveLength(1);
    expect(r.dropped).toHaveLength(0);
  });

  it("выдуманная сумма отбрасывается", () => {
    const d = base();
    d.amounts[0].evidence.quote = "גמלה מלאה | 5,000 ש״ח";
    const r = verifyDraft(d, sections);
    expect(r.draft?.amounts).toHaveLength(0);
    expect(r.dropped[0]).toMatchObject({ path: "amounts[0]", reason: "цитаты нет в источнике" });
  });

  it("неверный якорь чинится, если цитата есть в другой секции", () => {
    const d = base();
    d.eligibility[0].evidence.anchor = anchorOf("סכומים");
    const r = verifyDraft(d, sections);
    expect(r.draft?.eligibility[0].evidence.anchor).toBe(anchorOf("מי זכאי?"));
  });

  it("если названия нет в тексте, отбрасывается весь черновик", () => {
    const d = base();
    d.nameHe = "קצבת נכות כללית";
    expect(verifyDraft(d, sections).draft).toBeNull();
  });

  it("критерии с неизвестной переменной убираются, текст условия остаётся", () => {
    const d = base();
    d.eligibility[0].criteria = { "<": [{ var: "shoe_size" }, 18] };
    const r = verifyDraft(d, sections);
    expect(r.draft?.eligibility).toHaveLength(1);
    expect(r.draft?.eligibility[0].criteria).toBeUndefined();
    expect(r.dropped[0].path).toBe("eligibility[0].criteria");
  });
});

describe("validateCriteria", () => {
  it("принимает допустимое", () => {
    expect(validateCriteria({ and: [{ "<": [{ var: "child_age_years" }, 18] }, { "==": [{ var: "diagnosis" }, "autism"] }] })).toEqual([]);
  });
  it("отклоняет неизвестный оператор", () => {
    expect(validateCriteria({ eval: ["x"] })).toHaveLength(1);
  });
});

describe("diffJson", () => {
  it("видит изменение суммы, добавление и удаление, игнорируя якоря", () => {
    const a = { amounts: [{ label: "полное", value: "3,000", evidence: { quote: "q", anchor: "s-1" } }], deadlines: [{ text: "30 дней", evidence: { quote: "q2", anchor: "s-1" } }] };
    const b = { amounts: [{ label: "полное", value: "3,200", evidence: { quote: "q", anchor: "s-9" } }], eligibility: [{ text: "новое", evidence: { quote: "q3", anchor: "s-2" } }] };
    const kinds = diffJson(a, b).map((d) => `${d.kind}:${d.path}`);
    expect(kinds).toContain("changed:amounts[полное].value");
    expect(kinds.some((k) => k.startsWith("added:eligibility"))).toBe(true);
    expect(kinds.some((k) => k.startsWith("removed:deadlines"))).toBe(true);
    expect(kinds.some((k) => k.includes("anchor"))).toBe(false);
  });
  it("одинаковое не даёт различий", () => {
    const a = { amounts: [{ label: "x", value: "1", evidence: { quote: "q", anchor: "a" } }] };
    expect(diffJson(a, structuredClone(a))).toEqual([]);
  });
});

describe("RobotsCache", () => {
  const mk = (status: number, body = "") => new RobotsCache(async () => ({ status, body }), "TestBot/1");
  it("уважает Disallow", async () => {
    const r = mk(200, "User-agent: *\nDisallow: /private/\nCrawl-delay: 7\n");
    expect(await r.allowed("https://a.test/private/x")).toBe(false);
    expect(await r.allowed("https://a.test/open")).toBe(true);
    expect(await r.crawlDelayMs("https://a.test/open")).toBe(7000);
  });
  it("404 на robots.txt = можно", async () => {
    expect(await mk(404).allowed("https://a.test/x")).toBe(true);
  });
  it("ошибка сервера на robots.txt = нельзя (осторожно)", async () => {
    expect(await mk(503).allowed("https://a.test/x")).toBe(false);
  });
});

import { canonicalSlug } from "../src/extract/extract";
describe("canonicalSlug", () => {
  const known = [{ slug: "disabled-child-allowance", nameHe: "ילד נכה" }];
  it("сводит slug с хвостом аспекта к известной льготе", () => {
    expect(canonicalSlug("disabled-child-allowance-amounts", known)).toBe("disabled-child-allowance");
    expect(canonicalSlug("disabled-child-allowance-eligibility", known)).toBe("disabled-child-allowance");
    expect(canonicalSlug("disabled-child-allowance-payment", known)).toBe("disabled-child-allowance");
  });
  it("не трогает известные и действительно новые льготы", () => {
    expect(canonicalSlug("disabled-child-allowance", known)).toBe("disabled-child-allowance");
    expect(canonicalSlug("mobility-allowance", known)).toBe("mobility-allowance");
    expect(canonicalSlug("other-benefit-amounts", known)).toBe("other-benefit-amounts");
  });
});
