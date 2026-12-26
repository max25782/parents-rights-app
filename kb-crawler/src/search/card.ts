import type { Db } from "../db";

type Item = { text?: string; label?: string; value?: string; asOf?: string };
type Data = {
  nameHe: string;
  summary?: Item;
  eligibility?: Item[];
  amounts?: Item[];
  requiredDocuments?: Item[];
  howToApply?: Item[];
  deadlines?: Item[];
  appeal?: Item;
};

export const CARD_ANCHOR = "card";
const MAX = 1900; // эмбеддер режет вход на 2000 символов

/**
 * Одна льгота = один короткий чанк: название, суть, условия, суммы, сроки.
 * Берётся из утверждённых полей, а не из целой секции сайта, поэтому у разных льгот
 * одной страницы карточки различаются и поиск перестаёт выдавать одинаковые оценки.
 */
export function buildCard(d: Data): string {
  const parts: string[] = [d.nameHe];
  if (d.summary?.text) parts.push(d.summary.text);
  const list = (title: string, xs?: Item[]) => {
    const t = (xs ?? []).map((x) => x.text).filter(Boolean);
    if (t.length) parts.push(`${title}: ${t.join("; ")}`);
  };
  list("תנאי זכאות", d.eligibility);
  const am = (d.amounts ?? []).map((a) => `${a.label}: ${a.value}${a.asOf ? ` (${a.asOf})` : ""}`);
  if (am.length) parts.push(`סכומים: ${am.join("; ")}`);
  list("מסמכים", d.requiredDocuments);
  list("הגשה", d.howToApply);
  list("מועדים", d.deadlines);
  if (d.appeal?.text) parts.push(`ערר: ${d.appeal.text}`);
  return parts.join("\n").slice(0, MAX);
}

/** Пересобрать карточки для последней версии каждой активной льготы. Эмбеддинг считает команда embed. */
export async function rebuildCards(db: Db): Promise<number> {
  const versions = await db.benefitVersion.findMany({
    where: { benefit: { status: "ACTIVE" }, validTo: null },
    select: { id: true, data: true },
  });
  let n = 0;
  for (const v of versions) {
    await db.kbChunk.deleteMany({ where: { benefitVersionId: v.id, sectionAnchor: CARD_ANCHOR } });
    await db.kbChunk.create({ data: { benefitVersionId: v.id, sectionAnchor: CARD_ANCHOR, contentHe: buildCard(v.data as unknown as Data) } });
    n++;
  }
  return n;
}
