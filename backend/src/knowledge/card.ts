type Item = { text?: string; label?: string; value?: string; asOf?: string };
export type CardData = {
  nameHe: string;
  summary?: Item;
  eligibility?: Item[];
  amounts?: Item[];
  requiredDocuments?: Item[];
  howToApply?: Item[];
  deadlines?: Item[];
  appeal?: Item;
};

const MAX = 1900;

/** Поля данных приходят из базы как есть: список, строка или мусор. Карточка не должна падать от формы данных. */
const asItems = (v: unknown): Item[] =>
  (Array.isArray(v) ? v : v == null ? [] : [v]).flatMap((x) =>
    typeof x === "string" ? [{ text: x }] : x && typeof x === "object" ? [x as Item] : [],
  );

/** Карточка льготы: то же, что строит краулер для поиска (kb-crawler/src/search/card.ts). Эксперт видит именно её. */
export function buildCard(d: CardData): string {
  const parts: string[] = [d.nameHe];
  const summary = asItems(d.summary)[0]?.text;
  if (summary) parts.push(summary);
  const list = (title: string, xs?: unknown) => {
    const t = asItems(xs).map((x) => x.text).filter(Boolean);
    if (t.length) parts.push(`${title}: ${t.join("; ")}`);
  };
  list("תנאי זכאות", d.eligibility);
  const am = asItems(d.amounts).map((a) => `${a.label}: ${a.value}${a.asOf ? ` (${a.asOf})` : ""}`);
  if (am.length) parts.push(`סכומים: ${am.join("; ")}`);
  list("מסמכים", d.requiredDocuments);
  list("הגשה", d.howToApply);
  list("מועדים", d.deadlines);
  const appeal = asItems(d.appeal)[0]?.text;
  if (appeal) parts.push(`ערר: ${appeal}`);
  return parts.join("\n").slice(0, MAX);
}
