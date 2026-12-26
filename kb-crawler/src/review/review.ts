import type { Db } from "../db";
import type { Section } from "../normalize/text";
import type { DiffEntry } from "../extract/diff";
import type { BenefitDraft } from "../extract/schema";
import { buildCard, CARD_ANCHOR } from "../search/card";

export async function listDrafts(db: Db, status: "PENDING" | "APPROVED" | "REJECTED" = "PENDING") {
  return db.ruleDraft.findMany({
    where: { status },
    orderBy: [{ risk: "asc" }, { createdAt: "asc" }],
    include: { rawDocument: { select: { url: true, source: { select: { slug: true, wave: true } } } } },
  });
}

/** Человекочитаемый вид черновика: слева источник, справа что извлечено. */
export async function showDraft(db: Db, id: string): Promise<string> {
  const d = await db.ruleDraft.findUniqueOrThrow({ where: { id }, include: { rawDocument: true } });
  const p = d.proposed as unknown as BenefitDraft;
  const lines: string[] = [];
  lines.push(`Черновик ${d.id}  [${d.status}]  риск: ${d.risk}`);
  const urls = new Set<string>([d.rawDocument.url]);
  for (const it of [p.summary, p.appeal, ...p.eligibility, ...p.amounts, ...p.requiredDocuments, ...p.howToApply, ...p.deadlines]) {
    const u = (it?.evidence as { url?: string } | undefined)?.url;
    if (u) urls.add(u);
  }
  lines.push(`Источники (${urls.size}): ${[...urls].join("  ")}`);
  lines.push(`Льгота: ${p.nameHe}  (${d.proposedSlug})${d.benefitId ? "  — обновление существующей" : "  — новая"}`);
  const group = (title: string, items: { text?: string; label?: string; value?: string; evidence: { quote: string; url?: string } }[]) => {
    if (!items.length) return;
    lines.push(`\n${title}:`);
    for (const it of items) {
      lines.push(`  • ${it.label ? `${it.label}: ${it.value}` : it.text}`);
      lines.push(`      цитата: «${it.evidence.quote}»`);
      if (it.evidence.url) lines.push(`      страница: ${it.evidence.url}`);
    }
  };
  if (p.summary) group("Кратко", [p.summary]);
  group("Кому положено", p.eligibility);
  group("Суммы", p.amounts);
  group("Документы", p.requiredDocuments);
  group("Как подать", p.howToApply);
  group("Сроки", p.deadlines);
  if (p.appeal) group("Обжалование", [p.appeal]);
  const diff = d.diff as unknown as DiffEntry[] | null;
  if (diff?.length) {
    lines.push("\nИзменения относительно утверждённой версии:");
    for (const e of diff) lines.push(`  ${e.kind === "added" ? "+" : e.kind === "removed" ? "−" : "~"} ${e.path}${e.old ? `  было: ${e.old}` : ""}${e.new ? `  стало: ${e.new}` : ""}`);
  }
  const dropped = d.droppedFields as unknown as { path: string; reason: string }[] | null;
  if (dropped?.length) {
    lines.push("\nОтброшено при проверке цитат:");
    for (const x of dropped) lines.push(`  ✗ ${x.path}: ${x.reason}`);
  }
  return lines.join("\n");
}

/** Утвердить: новая версия льготы + чанки для поиска. Применяется только человеком. */
export async function approveDraft(db: Db, id: string, reviewerId: string, note?: string) {
  const draft = await db.ruleDraft.findUniqueOrThrow({ where: { id }, include: { rawDocument: { include: { source: true } } } });
  if (draft.status !== "PENDING") throw new Error(`черновик в статусе ${draft.status}, утверждать нельзя`);
  const p = draft.proposed as unknown as BenefitDraft;

  // Условия права обычно альтернативные («по любому из оснований»), поэтому склеивать их через and нельзя:
  // получится «нужны все основания сразу». Общий критерий остаётся пустым (оценка даёт «неизвестно»),
  // а критерии отдельных условий хранятся внутри data.eligibility[*].criteria.
  const criteria = {};
  // criteria остаются и внутри условий: так следующий черновик сможет слиться с этой версией без потерь

  type Ev = { quote: string; anchor: string; url?: string; docId?: string };
  const items = [p.summary, p.appeal, ...p.eligibility, ...p.amounts, ...p.requiredDocuments, ...p.howToApply, ...p.deadlines];
  const evidences = items.filter((x): x is NonNullable<typeof x> => !!x).map((x) => x.evidence as Ev);

  // страницы, с которых набрана льгота (у старых черновиков docId нет: берём основной документ)
  const docIds = new Set<string>([draft.rawDocumentId, ...evidences.map((e) => e.docId).filter((x): x is string => !!x)]);
  const docs = new Map(
    (await db.rawDocument.findMany({ where: { id: { in: [...docIds] } } })).map((d) => [d.id, d]),
  );

  // когда страницы в последний раз забирали с сайта: бот показывает «по состоянию на …»
  const checkedAt = new Date(Math.max(...[...docs.values()].map((d) => d.fetchedAt.getTime()), draft.rawDocument.fetchedAt.getTime())).toISOString();

  const anchors = new Map<string, { docId: string; anchor: string }>();
  const refs: { url: string; anchor: string; quote: string }[] = [];
  for (const e of evidences) {
    const docId = e.docId ?? draft.rawDocumentId;
    anchors.set(`${docId}#${e.anchor}`, { docId, anchor: e.anchor });
    refs.push({ url: e.url ?? docs.get(docId)?.url ?? draft.rawDocument.url, anchor: e.anchor, quote: e.quote });
  }

  return db.$transaction(async (tx) => {
    const benefit = await tx.benefit.upsert({
      where: { slug: draft.proposedSlug },
      create: {
        slug: draft.proposedSlug,
        nameHe: p.nameHe,
        provider: p.provider ?? draft.rawDocument.source.authority,
        category: p.category ?? draft.rawDocument.source.topic,
        jurisdiction: draft.rawDocument.source.jurisdiction,
        status: "ACTIVE",
      },
      update: { nameHe: p.nameHe, status: "ACTIVE" },
    });
    const last = await tx.benefitVersion.findFirst({ where: { benefitId: benefit.id }, orderBy: { version: "desc" } });
    const version = await tx.benefitVersion.create({
      data: {
        benefitId: benefit.id,
        version: (last?.version ?? 0) + 1,
        validFrom: new Date(),
        data: { ...p, checkedAt } as unknown as object,
        criteria: criteria as unknown as object,
        sourceRefs: refs as unknown as object,
        approvedBy: reviewerId,
      },
    });
    for (const { docId, anchor } of anchors.values()) {
      const sections = (docs.get(docId)?.sections ?? []) as unknown as Section[];
      const s = sections.find((x) => x.anchor === anchor);
      if (s) await tx.kbChunk.create({ data: { benefitVersionId: version.id, sectionAnchor: anchor, contentHe: `${s.heading}\n${s.text}`.slice(0, 6000) } });
    }
    await tx.kbChunk.create({ data: { benefitVersionId: version.id, sectionAnchor: CARD_ANCHOR, contentHe: buildCard(p) } });
    // суммы с датой: отдельный чанк, чтобы поиск находил цифру вместе с датой, к которой она относится
    const dated = p.amounts.filter((a) => a.asOf);
    if (dated.length) {
      const lines = dated.map((a) => `${a.label}: ${a.value} (${a.asOf})`);
      await tx.kbChunk.create({
        data: { benefitVersionId: version.id, sectionAnchor: "amounts-asof", contentHe: `${p.nameHe}\nסכומים (נבדק לאחרונה: ${checkedAt.slice(0, 10)})\n${lines.join("\n")}` },
      });
    }
    await tx.ruleDraft.update({
      where: { id },
      data: { status: "APPROVED", reviewerId, reviewedAt: new Date(), benefitId: benefit.id, note },
    });
    // предыдущую версию закрываем датой
    if (last) await tx.benefitVersion.update({ where: { id: last.id }, data: { validTo: new Date() } });
    return { benefitId: benefit.id, version: version.version };
  });
}

export async function rejectDraft(db: Db, id: string, reviewerId: string, note: string) {
  return db.ruleDraft.update({ where: { id }, data: { status: "REJECTED", reviewerId, reviewedAt: new Date(), note } });
}
