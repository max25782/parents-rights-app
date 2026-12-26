import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { z } from "zod";
import { LLM, type LlmPort } from "../llm/llm.port";
import { Prisma } from "../kb/generated/client";
import { QUERY_EMBEDDER, type QueryEmbedder } from "./embedder";
import { KbPrismaService } from "./kb-prisma.service";

export interface Hit {
  slug: string;
  jurisdiction: string;
  nameHe: string;
  anchor: string | null;
  /** разделы страницы источника, которые поиск нашёл для этой льготы (лучший первым) */
  anchors?: string[];
  score: number;
  content: string;
}

/** Токен для подмены в тестах (pgvector в тестовой базе нет). */
export const RETRIEVER = Symbol("RETRIEVER");
export interface Retriever {
  retrieve(question: string, opts: { city?: string; k?: number }): Promise<Hit[]>;
}

/** Город семьи + национальные правила. Город без данных в базе даёт только национальные. */
export function jurisdictionsFor(city?: string): string[] {
  const c = (city ?? "").trim().toLowerCase();
  return c && c !== "national" && !c.startsWith("other:") ? [c, "national"] : ["national"];
}

/** Reciprocal rank fusion: несколько ранжирований в одно. */
export function fuseRanks(lists: Hit[][], k = 60): Hit[] {
  const acc = new Map<string, { hit: Hit; rrf: number }>();
  for (const list of lists) {
    list.forEach((h, i) => {
      const cur = acc.get(h.slug);
      const add = 1 / (k + i + 1);
      if (!cur) acc.set(h.slug, { hit: h, rrf: add });
      else {
        cur.rrf += add;
        const anchors = [...new Set([...(cur.hit.anchors ?? []), ...(h.anchors ?? [])])];
        if (h.score > cur.hit.score) cur.hit = { ...h };
        cur.hit.anchors = anchors;
      }
    });
  }
  return [...acc.values()].sort((a, b) => b.rrf - a.rrf).map((x) => x.hit);
}

const RewriteSchema = z.object({ queryHe: z.string().describe("Поисковый запрос на иврите") });
const REWRITE_SYSTEM =
  "Rewrite a parent's question as ONE short Hebrew search query for a knowledge base made of Israeli National Insurance, ministry and municipal pages about benefits for children with disabilities. Use the official Hebrew terms (e.g. הנחה בארנונה, גמלת ילד נכה, הורה עצמאי, תג חניה לנכה). Do not add facts that are not in the question. Do not mention a city name unless the question does.";

/**
 * Retrieval v2 (как в kb-crawler): запрос в двух видах (исходный и ивритский), карточки и обычные чанки,
 * город и страна ищутся раздельно (60/40), ранги сливаются RRF.
 */
@Injectable()
export class KbRetriever implements Retriever {
  private readonly log = new Logger(KbRetriever.name);
  constructor(
    private readonly kb: KbPrismaService,
    @Inject(QUERY_EMBEDDER) private readonly embedder: QueryEmbedder,
    @Optional() @Inject(LLM) private readonly llm?: LlmPort,
  ) {}

  async retrieve(question: string, opts: { city?: string; k?: number } = {}): Promise<Hit[]> {
    const k = opts.k ?? 5;
    const queries = [question];
    const rewritten = await this.rewrite(question);
    if (rewritten) queries.push(rewritten);
    const vectors = await Promise.all(queries.map((q) => this.embedder.embedQuery(q)));
    const groups = jurisdictionsFor(opts.city);
    const split = groups.length > 1 ? [[groups[0]], ["national"]] : [["national"]];
    const quota = split.length > 1 ? [Math.ceil(k * 0.6), k - Math.ceil(k * 0.6)] : [k];
    const out: Hit[] = [];
    for (let g = 0; g < split.length; g++) {
      const lists: Hit[][] = [];
      for (const v of vectors) {
        lists.push(await this.search(v, split[g], true));
        lists.push(await this.search(v, split[g], false));
      }
      out.push(...fuseRanks(lists).slice(0, quota[g]));
    }
    return out;
  }

  private async rewrite(question: string): Promise<string | null> {
    if (!this.llm || !this.llm.modelsFor("expert").length) return null;
    try {
      return (await this.llm.structured({ agent: "expert", system: REWRITE_SYSTEM, user: question, toolName: "save_query", schema: RewriteSchema })).queryHe;
    } catch (e) {
      this.log.warn(`не удалось перевести запрос на иврит, ищем по исходному: ${(e as Error).message}`);
      return null;
    }
  }

  private async search(vector: number[], jurisdictions: string[], cardsOnly: boolean, pool = 40, k = 20): Promise<Hit[]> {
    const literal = `[${vector.join(",")}]`;
    const rows = await this.kb.$queryRaw<{ slug: string; jurisdiction: string; nameHe: string; anchor: string | null; score: number; content: string }[]>`
      SELECT b."slug" AS slug, b."jurisdiction" AS jurisdiction, b."nameHe" AS "nameHe",
             c."sectionAnchor" AS anchor, c."contentHe" AS content,
             1 - (c."embedding" <=> ${literal}::vector) AS score
      FROM "KbChunk" c
      JOIN "BenefitVersion" v ON v."id" = c."benefitVersionId" AND v."validTo" IS NULL
      JOIN "Benefit" b ON b."id" = v."benefitId" AND b."status" = 'ACTIVE'
      WHERE c."embedding" IS NOT NULL
        AND b."jurisdiction" IN (${Prisma.join(jurisdictions)})
        AND (${!cardsOnly}::boolean OR c."sectionAnchor" = 'card')
      ORDER BY c."embedding" <=> ${literal}::vector
      LIMIT ${pool}`;
    const best = new Map<string, Hit>();
    for (const r of rows) {
      const cur = best.get(r.slug);
      if (!cur) best.set(r.slug, { ...r, score: Number(r.score), anchors: r.anchor && r.anchor !== "card" ? [r.anchor] : [] });
      else if (r.anchor && r.anchor !== "card" && cur.anchors!.length < 3 && !cur.anchors!.includes(r.anchor)) cur.anchors!.push(r.anchor);
    }
    return [...best.values()].slice(0, k);
  }
}
