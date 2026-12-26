import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { AgentOrchestrator } from "../agents/agent-orchestrator";
import { FACTS } from "../knowledge/fact-catalog";
import { KnowledgeService } from "../knowledge/knowledge.service";
import { RdsPrismaService } from "../rds/rds-prisma.service";

type Item = Record<string, unknown>;
const list = (v: unknown): Item[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Item[]) : []);

/**
 * Экран «Что вам положено». Решение (likely / unlikely / unknown) принимает код по критериям базы знаний,
 * модель в этом не участвует. Каждой льготе сопутствуют источники; оценки сохраняются вместе с версией правила.
 */
@Injectable()
export class RightsService {
  constructor(
    private readonly db: RdsPrismaService,
    private readonly knowledge: KnowledgeService,
    private readonly orchestrator: AgentOrchestrator,
  ) {}

  async forChild(ownerId: string, childId: string | undefined, opts: { all?: boolean } = {}) {
    const child = await this.pickChild(ownerId, childId);
    const profile = await this.orchestrator.loadProfile(child.id, { facts: {} });
    const assessed = await this.knowledge.assess(profile.facts, profile.residence);

    await this.persist(child.id, assessed);

    // «неизвестно» без недостающих фактов = правила в базе нет вообще: это не вариант для семьи, по умолчанию не показываем
    const noRule = (a: { verdict: string; missingFacts: string[] }) => a.verdict === "unknown" && a.missingFacts.length === 0;
    const visible = assessed.filter((a) => (opts.all ? true : a.verdict === "likely" || (a.verdict === "unknown" && !noRule(a))));
    const withoutRules = assessed.filter(noRule).length;
    const rank = { likely: 0, unknown: 1, unlikely: 2 } as const;
    visible.sort((a, b) => rank[a.verdict] - rank[b.verdict] || a.slug.localeCompare(b.slug));

    const missing = [...new Set(assessed.filter((a) => a.verdict === "unknown").flatMap((a) => a.missingFacts))];
    return {
      childId: child.id,
      residence: profile.residence ?? null,
      benefits: visible.map((a) => ({
        slug: a.slug,
        nameHe: a.nameHe,
        nameRu: a.nameRu,
        provider: a.provider,
        jurisdiction: a.jurisdiction,
        verdict: a.verdict,
        missingFacts: a.missingFacts,
        amounts: list(a.data.amounts).map(({ label, value, asOf }) => ({ label, value, asOf })),
        howToApply: list(a.data.howToApply).map(({ text, kind, url }) => ({ text, kind, url })),
        requiredDocuments: list(a.data.requiredDocuments).map(({ text }) => ({ text })),
        deadlines: list(a.data.deadlines).map(({ text }) => ({ text })),
        sources: a.sources.map((s) => ({ url: s.url, quote: s.quote })),
      })),
      /** факты, которые стоит уточнить у родителя (с вопросами для интерфейса) */
      questions: missing.filter((k) => FACTS[k]?.questionHe).map((k) => ({ fact: k, questionHe: FACTS[k].questionHe, questionRu: FACTS[k].questionRu })),
      withoutRules,
      noteHe: !opts.all && withoutRules > 0 ? `ל-${withoutRules} הטבות נוספות עדיין אין במאגר כללים שמאפשרים לבדוק אם הן מתאימות לכם. שאלו בצ'אט על הטבה מסוימת, ואענה לפי נוסח המקור.` : null,
      noteRu: !opts.all && withoutRules > 0 ? `Ещё для ${withoutRules} льгот в базе нет правил, по которым можно проверить, подходят ли они вам. Спросите в чате про конкретную льготу, и я отвечу по тексту источника.` : null,
      disclaimerRu: "זו הנחיה ולא התחייבות: ההחלטה היא של הגוף שנותן את ההטבה.",
    };
  }

  private async pickChild(ownerId: string, childId?: string) {
    if (childId) {
      const c = await this.db.child.findFirst({ where: { id: childId, ownerId }, select: { id: true } });
      if (!c) throw new NotFoundException();
      return c;
    }
    const all = await this.db.child.findMany({ where: { ownerId }, select: { id: true }, take: 2 });
    if (all.length !== 1) throw new BadRequestException({ code: "CHILD_REQUIRED" });
    return all[0];
  }

  /** История оценок: новая строка только если изменился вывод или версия правила. */
  private async persist(childId: string, assessed: { slug: string; version: number; verdict: "likely" | "unlikely" | "unknown"; missingFacts: string[] }[]) {
    const last = await this.db.eligibilityAssessment.findMany({ where: { childId }, orderBy: { createdAt: "desc" } });
    const latest = new Map<string, (typeof last)[number]>();
    for (const a of last) if (!latest.has(a.benefitSlug)) latest.set(a.benefitSlug, a);
    const verdictMap = { likely: "LIKELY", unlikely: "UNLIKELY", unknown: "UNKNOWN" } as const;
    const fresh = assessed.filter((a) => {
      const p = latest.get(a.slug);
      return !p || p.verdict !== verdictMap[a.verdict] || p.benefitVersion !== a.version;
    });
    if (fresh.length) {
      await this.db.eligibilityAssessment.createMany({
        data: fresh.map((a) => ({ childId, benefitSlug: a.slug, benefitVersion: a.version, verdict: verdictMap[a.verdict], missingFacts: a.missingFacts })),
      });
    }
  }
}
