import type { Db } from "../db";
import type { Section } from "../normalize/text";
import { diffJson } from "./diff";
import type { LlmClient } from "./llm";
import { annotate, mergeDrafts } from "./merge";
import { batchSections, buildUserPrompt, EXTRACT_SYSTEM, type KnownBenefit } from "./prompts";
import { BenefitDraft, ExtractionResult } from "./schema";
import { riskOf, verifyDraft, type Dropped } from "./verify";

export interface ExtractDeps {
  db: Db;
  llm: LlmClient;
  log?: (msg: string) => void;
}

export interface ExtractStats {
  documents: number;
  drafts: number;
  /** слито в уже существующий черновик другой страницы */
  updated: number;
  skippedOcr: number;
  failed: number;
  emptyPages: number;
}

const ASPECT_SUFFIX = /-(eligibility|conditions|criteria|amounts?|rates?|payment|payments|documents?|how-to-apply|apply|application|claim|submission|appeal|appeals|committee|overview)$/;

/**
 * Защита от дробления: модель иногда делает slug вида «benefit-amounts» для страницы про суммы.
 * Если без такого хвоста получается известная льгота, это та же льгота.
 */
export function canonicalSlug(slug: string, known: KnownBenefit[]): string {
  if (known.some((k) => k.slug === slug)) return slug;
  const base = slug.replace(ASPECT_SUFFIX, "");
  return base !== slug && known.some((k) => k.slug === base) ? base : slug;
}

/** «parking» из источника общины karnei-shomron → «karnei-shomron-parking»; повторно префикс не добавляем. */
export function withScope(slug: string, scope?: string): string {
  if (!scope) return slug;
  return slug.startsWith(`${scope}-`) ? slug : `${scope}-${slug}`;
}

/** Служебные поля утверждённой версии (дата проверки): не часть правила, в сравнении не участвуют. */
function withoutMeta<T>(v: T): T {
  if (!v || typeof v !== "object") return v;
  const { checkedAt: _c, ...rest } = v as Record<string, unknown>;
  return rest as T;
}

/** Слить одинаковые льготы из разных пачек секций одного документа. */
function mergeBySlug(items: BenefitDraft[]): BenefitDraft[] {
  const map = new Map<string, BenefitDraft>();
  for (const b of items) {
    const prev = map.get(b.slug);
    if (!prev) {
      map.set(b.slug, b);
      continue;
    }
    map.set(b.slug, {
      ...prev,
      summary: prev.summary ?? b.summary,
      appeal: prev.appeal ?? b.appeal,
      eligibility: [...prev.eligibility, ...b.eligibility],
      amounts: [...prev.amounts, ...b.amounts],
      requiredDocuments: [...prev.requiredDocuments, ...b.requiredDocuments],
      howToApply: [...prev.howToApply, ...b.howToApply],
      deadlines: [...prev.deadlines, ...b.deadlines],
    });
  }
  return [...map.values()];
}

export async function extractDocument(
  deps: ExtractDeps,
  doc: { id: string; url: string; title: string | null; sections: Section[] },
  known: KnownBenefit[] = [],
  /** код общины: льготы муниципального источника получают префикс и не сливаются с общенациональными */
  scope?: string,
): Promise<Array<{ draft: BenefitDraft; dropped: Dropped[] }>> {
  const found: BenefitDraft[] = [];
  const today = new Date().toISOString().slice(0, 10);
  // отладочный фильтр: EXTRACT_ONLY_TEXT=<подстрока> отправляет в модель только секции с этой подстрокой
  const only = process.env.EXTRACT_ONLY_TEXT;
  const sections = only ? doc.sections.filter((s) => s.text.includes(only)) : doc.sections;
  for (const batch of batchSections(sections)) {
    const raw = await deps.llm.extractStructured({
      system: EXTRACT_SYSTEM,
      user: buildUserPrompt({ url: doc.url, title: doc.title, sections: batch, known, today, municipal: !!scope }),
      toolName: "save_benefits",
      schema: ExtractionResult,
    });
    const parsed = ExtractionResult.safeParse(raw);
    if (!parsed.success) throw new Error(`ответ модели не соответствует схеме: ${parsed.error.message.slice(0, 300)}`);
    found.push(...parsed.data.benefits.map((b) => ({ ...b, slug: canonicalSlug(withScope(b.slug, scope), known) })));
  }

  const out: Array<{ draft: BenefitDraft; dropped: Dropped[] }> = [];
  for (const b of mergeBySlug(found)) {
    // известная льгота: название берём из базы, страница может называть её иначе
    const k = known.find((x) => x.slug === b.slug);
    const v = verifyDraft(k ? { ...b, nameHe: k.nameHe } : b, doc.sections, { skipNameCheck: !!k });
    if (v.draft) out.push({ draft: v.draft, dropped: v.dropped });
    else deps.log?.(`  отброшен целиком «${b.nameHe}»: ${v.dropped.map((d) => d.reason).join("; ")}`);
  }
  return out;
}

/** Все свежие документы, из которых ещё не делали черновики. */
export async function extractPending(deps: ExtractDeps, opts: { sourceSlug?: string; limit?: number } = {}): Promise<ExtractStats> {
  const { db } = deps;
  const stats: ExtractStats = { documents: 0, drafts: 0, updated: 0, skippedOcr: 0, failed: 0, emptyPages: 0 };

  const pages = await db.page.findMany({
    where: { status: "OK", currentDocId: { not: null }, ...(opts.sourceSlug ? { source: { slug: opts.sourceSlug } } : {}) },
    select: { currentDocId: true },
  });
  const ids = pages.map((p) => p.currentDocId!).filter(Boolean);
  const docs = await db.rawDocument.findMany({
    where: { id: { in: ids }, extractedAt: null },
    include: { source: true },
    take: opts.limit,
    orderBy: { fetchedAt: "asc" },
  });

  for (const doc of docs) {
    stats.documents++;
    if (doc.needsOcr) {
      stats.skippedOcr++;
      deps.log?.(`  нужен OCR, пропускаю: ${doc.url}`);
      continue;
    }
    try {
      // список уже известных льгот: чтобы модель не придумывала новые slug для той же льготы
      // общинный источник видит только льготы своей общины, национальный — только национальные:
      // так местные правила не попадают в общую льготу и наоборот
      const scope = doc.source.jurisdiction !== "national" ? doc.source.jurisdiction : undefined;
      const [benefits, pendingDrafts] = await Promise.all([
        db.benefit.findMany({ where: { jurisdiction: scope ?? "national" }, select: { slug: true, nameHe: true } }),
        db.ruleDraft.findMany({
          where: { status: "PENDING", rawDocument: { source: { jurisdiction: scope ?? "national" } } },
          select: { proposedSlug: true, proposed: true },
        }),
      ]);
      const known = new Map<string, KnownBenefit>();
      for (const b of benefits) known.set(b.slug, { slug: b.slug, nameHe: b.nameHe });
      for (const d of pendingDrafts) {
        const nameHe = (d.proposed as unknown as BenefitDraft).nameHe;
        if (!known.has(d.proposedSlug)) known.set(d.proposedSlug, { slug: d.proposedSlug, nameHe });
      }

      const results = await extractDocument(
        deps,
        { id: doc.id, url: doc.url, title: doc.title, sections: doc.sections as unknown as Section[] },
        [...known.values()],
        scope,
      );
      if (results.length === 0) stats.emptyPages++;

      for (const { draft: fresh, dropped } of results) {
        const tagged = annotate(fresh, { id: doc.id, url: doc.url });
        const benefit = await db.benefit.findUnique({
          where: { slug: tagged.slug },
          include: { versions: { orderBy: { version: "desc" }, take: 1 } },
        });
        const approved = (benefit?.versions[0]?.data ?? null) as unknown as BenefitDraft | null;
        const pending = await db.ruleDraft.findFirst({
          where: { proposedSlug: tagged.slug, status: "PENDING" },
          orderBy: { createdAt: "desc" },
        });

        // база для слияния: открытый черновик (он уже включает утверждённое), иначе утверждённая версия
        const base = pending ? (pending.proposed as unknown as BenefitDraft) : approved;
        const draft = mergeDrafts(base, tagged, doc.url);
        const diff = approved ? diffJson(withoutMeta(approved), withoutMeta(draft)) : null;

        // относительно утверждённой версии ничего не изменилось
        if (diff && diff.length === 0) {
          if (pending) await db.ruleDraft.update({ where: { id: pending.id }, data: { status: "SUPERSEDED" } });
          continue;
        }

        const allDropped = [
          ...((pending?.droppedFields ?? []) as unknown as Dropped[]),
          ...dropped.map((d) => ({ ...d, reason: `${d.reason} (${doc.url})` })),
        ];
        if (pending) {
          await db.ruleDraft.update({
            where: { id: pending.id },
            data: {
              proposed: draft as unknown as object,
              diff: diff as unknown as object,
              droppedFields: allDropped as unknown as object,
              risk: riskOf(draft, allDropped),
            },
          });
          stats.updated++;
        } else {
          await db.ruleDraft.create({
            data: {
              benefitId: benefit?.id ?? null,
              rawDocumentId: doc.id,
              proposedSlug: draft.slug,
              proposed: draft as unknown as object,
              diff: diff as unknown as object,
              droppedFields: allDropped as unknown as object,
              risk: riskOf(draft, allDropped),
            },
          });
          stats.drafts++;
        }
      }
      await db.rawDocument.update({ where: { id: doc.id }, data: { extractedAt: new Date() } });
    } catch (e) {
      stats.failed++;
      deps.log?.(`  ошибка извлечения ${doc.url}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return stats;
}
