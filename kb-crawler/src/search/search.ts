import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import { z } from "zod";
import type { Db } from "../db";
import type { LlmClient } from "../extract/llm";
import { Prisma } from "../generated/prisma/client";

export interface Hit {
  slug: string;
  jurisdiction: string;
  nameHe: string;
  anchor: string | null;
  score: number;
  content: string;
}

/** Город родителя + национальные правила. Город без данных в базе даёт только национальные. */
export function jurisdictionsFor(city?: string): string[] {
  const c = (city ?? "").trim().toLowerCase();
  return c && c !== "national" ? [c, "national"] : ["national"];
}

/** Для поиска Cohere требует input_type=search_query (документы считаются как search_document). */
export class CohereQueryEmbedder {
  private client: BedrockRuntimeClient;
  constructor(
    private modelId = process.env.BEDROCK_EMBED_MODEL ?? "cohere.embed-multilingual-v3",
    region = process.env.BEDROCK_REGION ?? process.env.AWS_REGION,
  ) {
    this.client = new BedrockRuntimeClient({ region });
  }
  async embedQuery(text: string): Promise<number[]> {
    const res = await this.client.send(
      new InvokeModelCommand({
        modelId: this.modelId,
        contentType: "application/json",
        accept: "application/json",
        body: JSON.stringify({ texts: [text.slice(0, 2000)], input_type: "search_query", truncate: "END" }),
      }),
    );
    return (JSON.parse(new TextDecoder().decode(res.body)).embeddings as number[][])[0];
  }
}

const RewriteSchema = z.object({ queryHe: z.string().describe("Поисковый запрос на иврите") });

/** Вопрос родителя (русский/иврит/английский) -> короткий запрос на иврите в терминах сайтов Битуах Леуми и муниципалитетов. */
export async function rewriteToHebrew(llm: LlmClient, question: string): Promise<string> {
  const out = await llm.extractStructured({
    system:
      "Rewrite a parent's question as ONE short Hebrew search query for a knowledge base made of Israeli National Insurance, ministry and municipal pages about benefits for children with disabilities. Use the official Hebrew terms (e.g. הנחה בארנונה, גמלת ילד נכה, הורה עצמאי, תג חניה לנכה). Do not add facts that are not in the question. Do not mention a city name unless the question does.",
    user: question,
    toolName: "save_query",
    schema: RewriteSchema,
  });
  return RewriteSchema.parse(out).queryHe;
}

/**
 * Ближайшие чанки только актуальной версии активных льгот, лучший чанк на льготу.
 * pool - сколько чанков брать до схлопывания по льготе.
 */
export async function searchKb(
  db: Db,
  queryVector: number[],
  opts: { jurisdictions: string[]; k?: number; pool?: number; cardsOnly?: boolean },
): Promise<Hit[]> {
  const k = opts.k ?? 5;
  const pool = opts.pool ?? 40;
  const literal = `[${queryVector.join(",")}]`;
  const rows = await db.$queryRaw<
    { slug: string; jurisdiction: string; nameHe: string; anchor: string | null; score: number; content: string }[]
  >`
    SELECT b."slug" AS slug, b."jurisdiction" AS jurisdiction, b."nameHe" AS "nameHe",
           c."sectionAnchor" AS anchor, c."contentHe" AS content,
           1 - (c."embedding" <=> ${literal}::vector) AS score
    FROM "KbChunk" c
    JOIN "BenefitVersion" v ON v."id" = c."benefitVersionId"
    JOIN "Benefit" b ON b."id" = v."benefitId"
    WHERE c."embedding" IS NOT NULL
      AND b."status" = 'ACTIVE'
      AND b."jurisdiction" IN (${Prisma.join(opts.jurisdictions)})
      AND (${!opts.cardsOnly}::boolean OR c."sectionAnchor" = 'card')
      AND v."version" = (SELECT max("version") FROM "BenefitVersion" WHERE "benefitId" = b."id")
    ORDER BY c."embedding" <=> ${literal}::vector
    LIMIT ${pool}`;
  const best = new Map<string, Hit>();
  for (const r of rows) if (!best.has(r.slug)) best.set(r.slug, { ...r, score: Number(r.score) });
  return [...best.values()].slice(0, k);
}

export type CaseStatus = "PASS" | "PART" | "MISS" | "GAP";

/** Сравнение найденных slug с ожидаемыми. Пустой ожидаемый список = вопрос, на который в базе ответа быть не должно. */
export function scoreCase(expected: string[], found: string[]): { status: CaseStatus; recall: number } {
  if (expected.length === 0) return { status: "GAP", recall: 1 };
  const hit = expected.filter((s) => found.includes(s)).length;
  const recall = hit / expected.length;
  return { status: recall === 1 ? "PASS" : recall > 0 ? "PART" : "MISS", recall };
}

/** Reciprocal rank fusion: список из нескольких ранжирований -> один. Чем выше место в любом из списков, тем выше итог. */
export function fuseRanks(lists: Hit[][], k = 60): Hit[] {
  const acc = new Map<string, { hit: Hit; rrf: number }>();
  for (const list of lists) {
    list.forEach((h, i) => {
      const cur = acc.get(h.slug);
      const add = 1 / (k + i + 1);
      if (!cur) acc.set(h.slug, { hit: h, rrf: add });
      else {
        cur.rrf += add;
        if (h.score > cur.hit.score) cur.hit = { ...h, content: h.content };
      }
    });
  }
  return [...acc.values()].sort((a, b) => b.rrf - a.rrf).map((x) => ({ ...x.hit, score: x.hit.score }));
}

/**
 * Основной поиск для агента-эксперта.
 * Запросы: исходный вопрос и (если есть llm) его перевод на иврит. Для каждого берём карточки и обычные чанки,
 * сливаем ранги. Город и страна ищутся раздельно, чтобы национальные льготы не вытесняли городские и наоборот.
 */
export async function retrieve(
  db: Db,
  embedder: { embedQuery(t: string): Promise<number[]> },
  llm: LlmClient | null,
  question: string,
  opts: { city?: string; k?: number },
): Promise<{ query: string; hits: Hit[] }> {
  const k = opts.k ?? 5;
  const queries = [question];
  if (llm) queries.push(await rewriteToHebrew(llm, question));
  const vectors = await Promise.all(queries.map((q) => embedder.embedQuery(q)));
  const groups = jurisdictionsFor(opts.city);
  const split = groups.length > 1 ? [[groups[0]], ["national"]] : [["national"]];
  const quota = split.length > 1 ? [Math.ceil(k * 0.6), k - Math.ceil(k * 0.6)] : [k];
  const out: Hit[] = [];
  for (let g = 0; g < split.length; g++) {
    const lists: Hit[][] = [];
    for (const v of vectors) {
      lists.push(await searchKb(db, v, { jurisdictions: split[g], k: 20, cardsOnly: true }));
      lists.push(await searchKb(db, v, { jurisdictions: split[g], k: 20 }));
    }
    out.push(...fuseRanks(lists).slice(0, quota[g]));
  }
  return { query: queries[queries.length - 1], hits: out };
}
