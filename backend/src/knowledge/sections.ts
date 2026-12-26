import { buildCard, type CardData } from "./card";

type Ev = { url?: string; anchor?: string; quote?: string };
type Item = { text?: string; label?: string; value?: string; asOf?: string; evidence?: Ev };
const FIELDS = ["eligibility", "amounts", "requiredDocuments", "howToApply", "deadlines"] as const;
type Field = (typeof FIELDS)[number];

export interface Section {
  url: string;
  /** подсказка о теме: последняя часть адреса страницы (autism, vaadatlut, שיעורי הגמלה ...) */
  title: string;
  anchors: Set<string>;
  items: Record<Field, Item[]>;
}

const asItems = (v: unknown): Item[] =>
  (Array.isArray(v) ? v : v == null ? [] : [v]).flatMap((x) =>
    typeof x === "string" ? [{ text: x }] : x && typeof x === "object" ? [x as Item] : [],
  );

export function titleOfUrl(url: string): string {
  const last = url.split(/[?#]/)[0].split("/").filter(Boolean).pop() ?? "";
  try {
    return decodeURIComponent(last).replace(/\.aspx?$/i, "").replace(/[-_]+/g, " ").trim();
  } catch {
    return last;
  }
}

/** Большая льгота собрана из многих страниц источника. Каждая страница = своя тема (диагноз, комиссия, ставки). */
export function splitSections(data: Record<string, unknown>): Section[] {
  const map = new Map<string, Section>();
  const get = (url: string) => {
    let s = map.get(url);
    if (!s) {
      s = { url, title: titleOfUrl(url), anchors: new Set(), items: { eligibility: [], amounts: [], requiredDocuments: [], howToApply: [], deadlines: [] } };
      map.set(url, s);
    }
    return s;
  };
  for (const f of FIELDS) {
    for (const it of asItems(data[f])) {
      const s = get(it.evidence?.url ?? "");
      s.items[f].push(it);
      if (it.evidence?.anchor) s.anchors.add(it.evidence.anchor);
    }
  }
  return [...map.values()];
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const itemLine = (f: Field, it: Item) =>
  f === "amounts" ? `${it.label ?? ""}: ${it.value ?? ""}${it.asOf ? ` (${it.asOf})` : ""}` : (it.text ?? "");
const HEAD: Record<Field, string> = {
  eligibility: "תנאי זכאות",
  amounts: "סכומים",
  requiredDocuments: "מסמכים",
  howToApply: "הגשה",
  deadlines: "מועדים",
};

function renderSection(s: Section, per = 260): string {
  const lines = FIELDS.flatMap((f) => {
    const xs = s.items[f].map((it) => cut(itemLine(f, it), per)).filter((x) => x.trim());
    return xs.length ? [`${HEAD[f]}: ${xs.join("; ")}`] : [];
  });
  return lines.length ? `— ${s.title}\n${lines.join("\n")}` : "";
}

const dedupe = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

const SMALL = 4500;
const BIG_CAP = 7000;

/**
 * Что эксперт видит про льготу. Малая льгота целиком, как раньше. Большая (десятки страниц): сначала темы, которые нашёл поиск
 * (anchors), затем общие страницы (ставки, подача, сроки), затем список остальных тем. Обрезка идёт по разделам, а не по середине списка.
 */
export function buildMaterialCard(data: Record<string, unknown>, anchors: string[] = []): string {
  const sections = splitSections(data);
  const totalChars = sections.reduce((n, s) => n + renderSection(s, 400).length, 0);
  if (sections.length <= 3 || totalChars <= SMALL) return buildCard(data as unknown as CardData);

  const want = new Set(anchors.filter((a) => a && a !== "card"));
  const matched = sections.filter((s) => [...s.anchors].some((a) => want.has(a))).slice(0, 3);
  const rest = sections.filter((s) => !matched.includes(s));
  const general = rest;

  const parts: string[] = [String(data.nameHe ?? "")];
  const sum = asItems(data.summary)[0];
  // краткое описание взято с одной страницы: показываем, только если это найденная тема (или темы не определены)
  if (sum?.text && (matched.length === 0 || (sum.evidence?.anchor && want.has(sum.evidence.anchor)))) parts.push(sum.text);

  for (const s of matched) parts.push(renderSection(s, 300));

  // общие сведения: ставки и суммы со всех страниц, затем подача, сроки, обжалование
  const amounts = dedupe(general.flatMap((s) => s.items.amounts.map((it) => cut(itemLine("amounts", it), 200))));
  if (amounts.length) parts.push(`סכומים (כללי): ${amounts.slice(0, 20).join("; ")}`);
  const apply = dedupe(general.flatMap((s) => s.items.howToApply.map((it) => cut(it.text ?? "", 200))));
  if (apply.length) parts.push(`הגשה (כללי): ${apply.slice(0, 5).join("; ")}`);
  const dl = dedupe(general.flatMap((s) => s.items.deadlines.map((it) => cut(it.text ?? "", 200))));
  if (dl.length) parts.push(`מועדים (כללי): ${dl.slice(0, 5).join("; ")}`);
  const appeal = asItems(data.appeal)[0]?.text;
  if (appeal) parts.push(`ערר: ${cut(appeal, 300)}`);

  let out = parts.join("\n");
  const other = rest.filter((s) => !matched.includes(s)).map((s) => s.title).filter(Boolean);
  if (other.length) out += `\nנושאים נוספים במאגר (פרטים לפי בקשה): ${dedupe(other).slice(0, 40).join(", ")}`;
  return cut(out, BIG_CAP);
}
