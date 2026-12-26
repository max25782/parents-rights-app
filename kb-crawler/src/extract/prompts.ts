import type { Section } from "../normalize/text";
import { FACT_CATALOG } from "./schema";

export const EXTRACT_SYSTEM = `You extract structured rules about benefits and rights from Israeli government and service-provider pages written in Hebrew.

Hard rules:
1. Extract ONLY what the text explicitly states. Never infer, generalise, or fill gaps from background knowledge.
2. Every item must carry evidence.quote: an exact, character-for-character copy of a passage from the section text (Hebrew, no translation, no paraphrase, no ellipsis) and evidence.anchor: the anchor of the section it came from. If you cannot quote it, do not output the item.
3. Amounts, thresholds, percentages and dates must be copied exactly as written. Do not convert or calculate.
4. If the page does not describe a specific benefit or right (navigation page, news item, general info), return an empty "benefits" array.
5. One benefit = one distinct entitlement. Do not merge different benefits, but also do not split one benefit into per-aspect pieces (see 8a).
6. "criteria" is optional json-logic for eligibility conditions. Allowed operators: and, or, !, ==, !=, <, <=, >, >=, in, var. Allowed variables for "var": ${FACT_CATALOG.join(", ")}. If a condition cannot be expressed with these, omit "criteria" for that condition and keep the text.
7. slug is a lowercase latin kebab-case identifier you derive from the benefit name.
8. nameHe must be a name that literally appears on the page (a heading or a sentence).
8a. A benefit is described on many pages of one site section: overview, eligibility conditions, amounts, payment, how to apply, documents, medical committee, appeal. These pages are ASPECTS of ONE benefit, not separate benefits. If the page is about any aspect of one of the KNOWN BENEFITS listed in the user message, you MUST reuse that benefit's exact slug and nameHe. NEVER create a new slug by adding a suffix such as -eligibility, -amounts, -payment, -documents, -how-to-apply, -appeal or -conditions. Create a new slug only for a genuinely different entitlement.
9. Never output an item that states an absence ("no deadline is mentioned", "no documents required") unless the text says so explicitly. If the page does not say something, omit the field.
10. The quote itself must state the fact. Do not use headings, menu items, breadcrumbs, button labels or link texts as evidence, and never join fragments from different places into one quote.
11. A landing or overview page that only links to other pages and states no concrete amounts, conditions, steps or deadlines: return an empty "benefits" array.
12. Stay on THIS benefit. Some entitlements are described on pages next to the disabled-child allowance but are SEPARATE benefits, each with its own slug and nameHe from the page: the disability certificate (תעודת נכה → slug disability-certificate), the disabled parking tag (תג חנייה לנכה → slug disabled-parking-tag), the mobility allowance (קצבת ניידות → slug mobility-allowance). When the page is about one of them, return that benefit as a NEW benefit with its own slug, even if a similar-looking benefit is in the KNOWN BENEFITS list; never add its items to the disabled-child allowance. Mentioning such a right in one sentence on an allowance page is not a reason to extract it there.
13. "appeal" is only for objecting to a decision (appeal, objection, request for reconsideration, labour court). Put its deadline in the same item. Do not put it into "deadlines". The text of an item must say exactly what the quote says: a request to the branch is not an "appeal to a committee" unless the quote says so.
14. Do not derive a statement from a table header or a row label. If a table says who gets what, quote the cell that states the rule.
15. For every benefit amount table, include the base rate for each percentage tier that the text gives with a shekel amount (for example 50%, 100%, 112%, 188%, 235%), each as its own amount item with the "from" date if the text gives one.
16. For every amount, put into "asOf" the exact phrase from the text that says when the figure applies (for example «נכון לינואר 2026», «לשנת 2025», «החל מ-01.01.2026»). Copy it, do not guess or convert. Omit "asOf" if the text gives no date.
17. If the page lists the same amount for several past years or periods (a history table), extract only the most recent period, not the older ones.
18. The user message starts with TODAY. Do not extract application windows, registration periods or deadlines that ended before TODAY (for example a window "until 06.08.2026" when TODAY is later). Ongoing rules, validity periods and durations ("valid for three years") are fine.`;

/** Подсказка только для страниц муниципальных источников: услуги общины тоже считаются льготами. */
export const MUNICIPAL_HINT = `MUNICIPAL SOURCE: this page belongs to a local authority. A service of the authority (a treatment centre, transport for pupils, an accommodation, a discount) counts as a benefit when the text states at least one of: who may use it, how to apply or register, required documents, a price or tariff, or a duration. Rule 4 and 11 still apply to pages that only describe what a profession is, list opening hours or phone numbers, or give a timetable. Prices for residents and non-residents are separate amount items, each quoted from its own table cell. Do not quote names or phone numbers of employees as evidence. Use the shortest verbatim quote that proves each fact. SCOPE: this knowledge base serves parents of children with special needs and people with disabilities. On a municipal page that lists many discounts or services, extract only those that can apply to: disability or special needs (a child or an adult), special education, parents of a disabled child, low income or social-assistance recipients, single parents, and carers. Skip discounts for soldiers and veterans, terror victims, Holocaust-related groups, Zion prisoners, businesses, artists and similar groups, and do not output them even partially. A discount may be described only in a short note (e.g. a line starting with a notice marker) without any heading; extract it too and set nameHe to a literal phrase copied from that note, never a paraphrase.`;

export interface KnownBenefit {
  slug: string;
  nameHe: string;
}

export function buildUserPrompt(input: { url: string; title: string | null; sections: Section[]; known?: KnownBenefit[]; today?: string; municipal?: boolean }): string {
  const body = input.sections.map((s) => `### [${s.anchor}] ${s.heading}\n${s.text}`).join("\n\n");
  const known = input.known?.length
    ? `KNOWN BENEFITS (reuse the exact slug and nameHe if the page is about the same benefit):\n${input.known.map((k) => `- ${k.slug} | ${k.nameHe}`).join("\n")}\n\n`
    : "";
  const municipal = input.municipal ? `${MUNICIPAL_HINT}\n\n` : "";
  return `${input.today ? `TODAY: ${input.today}\n` : ""}${municipal}${known}URL: ${input.url}\nTitle: ${input.title ?? ""}\n\n${body}`;
}

/** Режем слишком длинную секцию по абзацам (а если абзац длинный, по пробелу), чтобы ответ модели не обрывался. */
export function splitLongSection(s: Section, max: number): Section[] {
  if (s.text.length <= max) return [s];
  const pieces: string[] = [];
  let cur = "";
  const push = () => {
    if (cur.trim()) pieces.push(cur);
    cur = "";
  };
  for (let line of s.text.split("\n")) {
    while (line.length > max) {
      const cut = line.lastIndexOf(" ", max) > 0 ? line.lastIndexOf(" ", max) : max;
      if (cur) push();
      pieces.push(line.slice(0, cut));
      line = line.slice(cut).trimStart();
    }
    if (cur && cur.length + line.length + 1 > max) push();
    cur += (cur ? "\n" : "") + line;
  }
  push();
  return pieces.map((text, i) => ({ ...s, text, heading: pieces.length > 1 ? `${s.heading} (часть ${i + 1}/${pieces.length})` : s.heading }));
}

/** Делим длинный документ на пачки секций, чтобы не упереться ни в контекст, ни в лимит ответа. */
export function batchSections(sections: Section[], maxChars = 5_000): Section[][] {
  const batches: Section[][] = [];
  let cur: Section[] = [];
  let size = 0;
  for (const s of sections.flatMap((x) => splitLongSection(x, Math.floor(maxChars / 2)))) {
    const len = s.text.length + s.heading.length + 40;
    if (cur.length && size + len > maxChars) {
      batches.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(s);
    size += len;
  }
  if (cur.length) batches.push(cur);
  return batches;
}
