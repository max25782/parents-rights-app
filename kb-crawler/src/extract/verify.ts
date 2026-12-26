import type { Section } from "../normalize/text";
import { cleanText } from "../normalize/text";
import { validateCriteria, type BenefitDraft } from "./schema";

/** Для сравнения цитат: без огласовок, одинаковые кавычки, без пробелов и регистра. */
export function matchForm(s: string): string {
  return cleanText(s)
    .replace(/[֑-ׇ]/g, "") // огласовки и cantillation
    .replace(/[“”״„]/g, '"')
    .replace(/[‘’׳]/g, "'")
    .replace(/[‐-―]/g, "-")
    .replace(/\s+/g, "")
    .toLowerCase();
}

export interface Dropped {
  path: string;
  reason: string;
  quote?: string;
}

export interface VerifyResult {
  draft: BenefitDraft | null;
  dropped: Dropped[];
}

/**
 * Главная защита от галлюцинаций: каждое поле с цитатой должно найтись в тексте источника.
 * Поле без реальной цитаты удаляется. Если цитата нашлась в другой секции, чиним якорь.
 */
export function verifyDraft(draft: BenefitDraft, sections: Section[], opts: { skipNameCheck?: boolean } = {}): VerifyResult {
  const dropped: Dropped[] = [];
  const forms = sections.map((s) => ({ anchor: s.anchor, form: matchForm(`${s.heading}\n${s.text}`) }));
  const whole = forms.map((f) => f.form).join("");

  const check = <T extends { evidence: { quote: string; anchor: string } }>(item: T, path: string): T | null => {
    const q = matchForm(item.evidence.quote);
    if (q.length < 4) {
      dropped.push({ path, reason: "цитата слишком короткая", quote: item.evidence.quote });
      return null;
    }
    const own = forms.find((f) => f.anchor === item.evidence.anchor);
    if (own?.form.includes(q)) return item;
    const other = forms.find((f) => f.form.includes(q));
    if (other) return { ...item, evidence: { ...item.evidence, anchor: other.anchor } };
    dropped.push({ path, reason: "цитаты нет в источнике", quote: item.evidence.quote });
    return null;
  };

  const list = <T extends { evidence: { quote: string; anchor: string } }>(items: T[], name: string): T[] =>
    items.map((it, i) => check(it, `${name}[${i}]`)).filter((x): x is T => x !== null);

  // название должно встречаться в тексте дословно, иначе черновик ненадёжен целиком
  // (для известной льготы название берётся из утверждённой базы, а не со страницы)
  if (!opts.skipNameCheck && !whole.includes(matchForm(draft.nameHe))) {
    return { draft: null, dropped: [{ path: "nameHe", reason: "названия нет в тексте источника", quote: draft.nameHe }] };
  }

  const eligibility = list(draft.eligibility, "eligibility").map((e, i) => {
    if (e.criteria === undefined) return e;
    const errors = validateCriteria(e.criteria);
    if (errors.length) {
      dropped.push({ path: `eligibility[${i}].criteria`, reason: errors.join("; ") });
      const { criteria: _drop, ...rest } = e;
      return rest;
    }
    return e;
  });

  const summary = draft.summary ? check(draft.summary, "summary") ?? undefined : undefined;
  const appeal = draft.appeal ? check(draft.appeal, "appeal") ?? undefined : undefined;

  const verified: BenefitDraft = {
    ...draft,
    summary,
    appeal,
    eligibility,
    amounts: list(draft.amounts, "amounts"),
    requiredDocuments: list(draft.requiredDocuments, "requiredDocuments"),
    howToApply: list(draft.howToApply, "howToApply"),
    deadlines: list(draft.deadlines, "deadlines"),
  };
  return { draft: verified, dropped };
}

/** Суммы, пороги, сроки и условия права всегда идут на ручную проверку. */
export function riskOf(d: BenefitDraft, dropped: Dropped[]): "HIGH" | "NORMAL" {
  const sensitive = d.amounts.length + d.deadlines.length + d.eligibility.length + (d.appeal ? 1 : 0);
  return sensitive > 0 || dropped.length > 0 ? "HIGH" : "NORMAL";
}
