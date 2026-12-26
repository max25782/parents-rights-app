import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db";
import { CARD_ANCHOR } from "../src/search/card";
import { extractPending } from "../src/extract/extract";
import { MockLlm } from "../src/extract/llm";
import type { ExtractionResult } from "../src/extract/schema";
import { approveDraft, listDrafts, showDraft } from "../src/review/review";
import { dbAvailable, resetSchema, TEST_DB_URL } from "./helpers";

const available = await dbAvailable();

/** Одна льгота описана на трёх страницах сайта: обзор, суммы, порядок подачи. */
const PAGES = {
  overview: {
    url: "https://x.test/benefits/child/default",
    heading: "ילד נכה",
    text: "הביטוח הלאומי משתתף בהוצאות המשפחה שמגדלת ילד נכה.",
  },
  amounts: {
    url: "https://x.test/benefits/child/amounts",
    heading: "סכום הקצבה",
    text: "קצבה מלאה | 3,000 ש״ח לחודש",
  },
  apply: {
    url: "https://x.test/benefits/child/apply",
    heading: "הגשת תביעה",
    text: "ניתן להגיש תביעה באתר הביטוח הלאומי בצירוף המסמכים הנדרשים.",
  },
} as const;

describe.skipIf(!available)("одна льгота на нескольких страницах", () => {
  const db = createDb(TEST_DB_URL);
  beforeAll(resetSchema);

  async function addPage(p: { url: string; heading: string; text: string }, source: { id: string }) {
    const doc = await db.rawDocument.create({
      data: {
        sourceId: source.id,
        url: p.url,
        contentType: "text/html",
        contentHash: p.url,
        blobKey: "x",
        title: p.heading,
        text: p.text,
        sections: [{ anchor: "s1", heading: p.heading, text: p.text }],
        links: [],
      },
    });
    await db.page.create({ data: { sourceId: source.id, url: p.url, currentDocId: doc.id } });
    return doc;
  }

  const benefit = (partial: Partial<ExtractionResult["benefits"][number]>) =>
    ({
      slug: "disabled-child-allowance",
      nameHe: "ילד נכה",
      eligibility: [],
      amounts: [],
      requiredDocuments: [],
      howToApply: [],
      deadlines: [],
      ...partial,
    }) as ExtractionResult["benefits"][number];

  // «модель»: что она видит на странице, то и возвращает
  const llm = () =>
    new MockLlm((req) => {
      if (req.user.includes(PAGES.amounts.url))
        return { benefits: [benefit({ amounts: [{ label: "полная", value: "3,000 ש״ח", evidence: { quote: "קצבה מלאה | 3,000 ש״ח לחודש", anchor: "s1" } }] })] };
      if (req.user.includes(PAGES.apply.url))
        // на этой странице название другое, но slug известен из списка: проверка названия не должна ронять черновик
        return { benefits: [benefit({ nameHe: "תביעה", howToApply: [{ kind: "online", text: "подать онлайн", evidence: { quote: "ניתן להגיש תביעה באתר הביטוח הלאומי", anchor: "s1" } }] })] };
      return { benefits: [benefit({ summary: { text: "помощь семье", evidence: { quote: "הביטוח הלאומי משתתף בהוצאות המשפחה", anchor: "s1" } } })] };
    });

  it("страницы сливаются в один черновик, каждая цитата помнит свою страницу", async () => {
    const source = await db.source.create({
      data: { slug: "mp", name: "mp", authority: "btl", topic: "t", wave: 1, entryUrls: [], allowPrefixes: [], needsCuration: false },
    });
    for (const p of Object.values(PAGES)) await addPage(p, source);

    const stats = await extractPending({ db, llm: llm() }, {});
    expect(stats).toMatchObject({ documents: 3, drafts: 1, updated: 2, failed: 0 });

    const drafts = await listDrafts(db);
    expect(drafts).toHaveLength(1);
    const p = drafts[0].proposed as {
      nameHe: string;
      summary?: { evidence: { url: string } };
      amounts: { evidence: { url: string } }[];
      howToApply: { evidence: { url: string } }[];
    };
    expect(p.summary?.evidence.url).toBe(PAGES.overview.url);
    expect(p.amounts[0].evidence.url).toBe(PAGES.amounts.url);
    expect(p.howToApply[0].evidence.url).toBe(PAGES.apply.url);
    expect(p.nameHe).toBe("ילד נכה");

    const shown = await showDraft(db, drafts[0].id);
    expect(shown).toContain("Источники (3)");
    expect(shown).toContain(`страница: ${PAGES.amounts.url}`);
  });

  it("утверждение собирает версию и чанки со всех страниц", async () => {
    const [d] = await listDrafts(db);
    const res = await approveDraft(db, d.id, "max");
    expect(res.version).toBe(1);
    const v = await db.benefitVersion.findFirstOrThrow({ include: { chunks: true } });
    // по чанку на страницу и отдельная карточка льготы
    expect(v.chunks.filter((c) => c.sectionAnchor !== CARD_ANCHOR)).toHaveLength(3);
    expect(v.chunks).toHaveLength(4);
    const urls = (v.sourceRefs as { url: string }[]).map((r) => r.url).sort();
    expect(urls).toEqual([PAGES.amounts.url, PAGES.apply.url, PAGES.overview.url].sort());
  });

  it("страница с суммой изменилась после утверждения: версия 2 меняет только сумму, остальное не теряется", async () => {
    const source = await db.source.findUniqueOrThrow({ where: { slug: "mp" } });
    const page = await db.page.findFirstOrThrow({ where: { url: PAGES.amounts.url } });
    const newText = "קצבה מלאה | 3,200 ש״ח לחודש";
    const doc = await db.rawDocument.create({
      data: {
        sourceId: source.id, url: PAGES.amounts.url, contentType: "text/html", contentHash: "v2", blobKey: "x",
        title: "סכום הקצבה", text: newText, sections: [{ anchor: "s1", heading: "סכום הקצבה", text: newText }], links: [],
      },
    });
    await db.page.update({ where: { id: page.id }, data: { currentDocId: doc.id } });

    const changed = new MockLlm(() => ({
      benefits: [benefit({ amounts: [{ label: "полная", value: "3,200 ש״ח", evidence: { quote: "קצבה מלאה | 3,200 ש״ח לחודש", anchor: "s1" } }] })],
    }));
    const stats = await extractPending({ db, llm: changed }, {});
    expect(stats.drafts).toBe(1);

    const [d] = await listDrafts(db);
    const shown = await showDraft(db, d.id);
    expect(shown).toContain("было: 3,000 ש״ח");
    expect(shown).toContain("стало: 3,200 ש״ח");

    const r = await approveDraft(db, d.id, "max");
    expect(r.version).toBe(2);
    const v2 = await db.benefitVersion.findFirstOrThrow({ where: { version: 2 } });
    const data = v2.data as { summary?: unknown; amounts: { value: string }[]; howToApply: unknown[] };
    expect(data.amounts.map((a) => a.value)).toEqual(["3,200 ש״ח"]);
    expect(data.summary).toBeDefined(); // обзор с другой страницы сохранился
    expect(data.howToApply).toHaveLength(1); // порядок подачи тоже
  });

  it("модель не может выдать пункт без цитаты со страницы (защита работает и при слиянии)", async () => {
    const source = await db.source.findUniqueOrThrow({ where: { slug: "mp" } });
    const p = { url: "https://x.test/benefits/child/extra", heading: "נוסף", text: "מידע כללי." };
    await addPage(p, source);
    const liar = new MockLlm(() => ({
      benefits: [benefit({ deadlines: [{ text: "срока нет", evidence: { quote: "אין מועד הגשה מפורש", anchor: "s1" } }] })],
    }));
    await extractPending({ db, llm: liar }, {});
    const drafts = await listDrafts(db);
    for (const d of drafts) expect((d.proposed as { deadlines: unknown[] }).deadlines).toHaveLength(0);
  });
});
