import { Inject, Injectable } from "@nestjs/common";
import { verdictOfVersion, type Facts, type Verdict } from "./criteria";
import { QUERY_EMBEDDER, type QueryEmbedder } from "./embedder";
import { KbPrismaService } from "./kb-prisma.service";

export interface SourceRef {
  url: string;
  anchor: string;
  quote: string;
}

export interface BenefitAssessment {
  slug: string;
  nameHe: string;
  nameRu: string | null;
  provider: string | null;
  jurisdiction: string;
  version: number;
  verdict: Verdict;
  /** каких фактов не хватает, чтобы дать точный ответ: по ним интервьюер задаёт вопросы */
  missingFacts: string[];
  /** суммы, документы, как подавать, сроки, обжалование: как утвердил проверяющий */
  data: Record<string, unknown>;
  sources: SourceRef[];
}

export interface ChunkHit {
  slug: string;
  nameHe: string;
  sectionAnchor: string | null;
  contentHe: string;
  distance: number;
  sources: SourceRef[];
}

@Injectable()
export class KnowledgeService {
  constructor(
    private readonly kb: KbPrismaService,
    @Inject(QUERY_EMBEDDER) private readonly embedder: QueryEmbedder,
  ) {}

  /** Действующие утверждённые версии: национальные + для общины семьи. */
  private activeVersions(residence?: string) {
    const jurisdictions = ["national", ...(residence ? [residence] : [])];
    return this.kb.benefitVersion.findMany({
      where: { validTo: null, benefit: { status: "ACTIVE", jurisdiction: { in: jurisdictions } } },
      include: { benefit: true },
      orderBy: { benefit: { slug: "asc" } },
    });
  }

  /**
   * Что семье, вероятно, положено. Решает код по критериям, а не модель.
   * likely / unlikely / unknown. «unknown» = не хватает фактов, смотри missingFacts.
   */
  async assess(facts: Facts, residence?: string): Promise<BenefitAssessment[]> {
    const versions = await this.activeVersions(residence ?? (facts.residence as string | undefined));
    return versions.map((v) => {
      const { verdict, missing } = verdictOfVersion(v.criteria, v.data, facts);
      return {
        slug: v.benefit.slug,
        nameHe: v.benefit.nameHe,
        nameRu: v.benefit.nameRu,
        provider: v.benefit.provider,
        jurisdiction: v.benefit.jurisdiction,
        version: v.version,
        verdict,
        missingFacts: missing,
        data: v.data as Record<string, unknown>,
        sources: v.sourceRefs as unknown as SourceRef[],
      };
    });
  }

  /** Все факты, которых не хватает хотя бы для одной льготы: список вопросов для интервью. */
  async nextQuestions(facts: Facts, residence?: string): Promise<string[]> {
    const assessed = await this.assess(facts, residence);
    const count = new Map<string, number>();
    for (const a of assessed) for (const m of a.missingFacts) count.set(m, (count.get(m) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k); // чаще нужные факты первыми
  }

  /** Заполнены ли критерии права хотя бы у одной льготы. Если нет, вопросы по критериям задать нельзя. */
  async hasCriteria(): Promise<boolean> {
    const rows = await this.kb.benefitVersion.findMany({ where: { validTo: null, benefit: { status: "ACTIVE" } }, select: { criteria: true, data: true } });
    const nonEmpty = (c: unknown) => c !== null && typeof c === "object" && !Array.isArray(c) && Object.keys(c as object).length > 0;
    return rows.some((r) => nonEmpty(r.criteria) || ((r.data as { eligibility?: { criteria?: unknown }[] } | null)?.eligibility ?? []).some((e) => nonEmpty(e?.criteria)));
  }

  async getBySlug(slug: string): Promise<BenefitAssessment | null> {
    const v = await this.kb.benefitVersion.findFirst({
      where: { validTo: null, benefit: { slug, status: "ACTIVE" } },
      include: { benefit: true },
    });
    if (!v) return null;
    return {
      slug: v.benefit.slug, nameHe: v.benefit.nameHe, nameRu: v.benefit.nameRu, provider: v.benefit.provider,
      jurisdiction: v.benefit.jurisdiction, version: v.version, verdict: "unknown", missingFacts: [],
      data: v.data as Record<string, unknown>, sources: v.sourceRefs as unknown as SourceRef[],
    };
  }

  /** Поиск по смыслу для агентов (pgvector, косинусное расстояние). Только утверждённое. */
  async search(query: string, opts: { residence?: string; limit?: number } = {}): Promise<ChunkHit[]> {
    const vector = `[${(await this.embedder.embedQuery(query)).join(",")}]`;
    const jurisdictions = ["national", ...(opts.residence ? [opts.residence] : [])];
    const limit = Math.min(Math.max(opts.limit ?? 5, 1), 20);

    const rows = await this.kb.$queryRaw<
      { slug: string; nameHe: string; sectionAnchor: string | null; contentHe: string; distance: number; sourceRefs: unknown }[]
    >`
      SELECT b."slug", b."nameHe", c."sectionAnchor", c."contentHe", v."sourceRefs",
             (c."embedding" <=> ${vector}::vector) AS distance
      FROM "KbChunk" c
      JOIN "BenefitVersion" v ON v."id" = c."benefitVersionId" AND v."validTo" IS NULL
      JOIN "Benefit" b ON b."id" = v."benefitId" AND b."status" = 'ACTIVE'
      WHERE c."embedding" IS NOT NULL AND b."jurisdiction" = ANY(${jurisdictions})
      ORDER BY c."embedding" <=> ${vector}::vector
      LIMIT ${limit}`;

    return rows.map((r) => ({
      slug: r.slug,
      nameHe: r.nameHe,
      sectionAnchor: r.sectionAnchor,
      contentHe: r.contentHe,
      distance: Number(r.distance),
      sources: (r.sourceRefs as SourceRef[]).filter((s) => s.anchor === r.sectionAnchor),
    }));
  }
}
