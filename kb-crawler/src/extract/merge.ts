import type { BenefitDraft } from "./schema";
import { matchForm } from "./verify";

/** Цитата + откуда она: страница и документ. url/docId проставляет код, а не модель. */
export type StoredEvidence = { quote: string; anchor: string; url?: string; docId?: string };
type WithEvidence = { evidence: StoredEvidence };

export function evidenceOf(item: WithEvidence): StoredEvidence {
  return item.evidence;
}

/** Пометить каждую цитату страницей, с которой она взята. */
export function annotate(draft: BenefitDraft, doc: { id: string; url: string }): BenefitDraft {
  const tag = <T extends WithEvidence>(x: T): T => ({ ...x, evidence: { ...x.evidence, url: doc.url, docId: doc.id } });
  return {
    ...draft,
    summary: draft.summary && tag(draft.summary),
    appeal: draft.appeal && tag(draft.appeal),
    eligibility: draft.eligibility.map(tag),
    amounts: draft.amounts.map(tag),
    requiredDocuments: draft.requiredDocuments.map(tag),
    howToApply: draft.howToApply.map(tag),
    deadlines: draft.deadlines.map(tag),
  };
}

/**
 * Одна льгота описана на многих страницах. Черновик копит пункты со всех страниц:
 * пункты с той же страницы, которую сейчас разбираем, заменяются новыми (страница могла измениться),
 * пункты с других страниц остаются, одинаковые цитаты не дублируются.
 */
export function mergeDrafts(base: BenefitDraft | null, add: BenefitDraft, url: string): BenefitDraft {
  if (!base) return add;
  const fromThisPage = (x: WithEvidence) => x.evidence.url === url;

  const list = <T extends WithEvidence>(a: T[], b: T[]): T[] => {
    const out = a.filter((x) => !fromThisPage(x));
    const seen = new Set(out.map((x) => matchForm(x.evidence.quote)));
    for (const x of b) {
      const k = matchForm(x.evidence.quote);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(x);
      }
    }
    return out;
  };
  const single = <T extends WithEvidence>(a: T | undefined, b: T | undefined): T | undefined =>
    a && !fromThisPage(a) ? a : b;

  return {
    ...base, // slug, название, провайдер: как в уже существующем черновике или версии
    summary: single(base.summary, add.summary),
    appeal: single(base.appeal, add.appeal),
    eligibility: list(base.eligibility, add.eligibility),
    amounts: list(base.amounts, add.amounts),
    requiredDocuments: list(base.requiredDocuments, add.requiredDocuments),
    howToApply: list(base.howToApply, add.howToApply),
    deadlines: list(base.deadlines, add.deadlines),
  };
}
