import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import type { Db } from "../db";

export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}

/**
 * Cohere multilingual через Bedrock, 1024 измерения (совпадает с vector(1024) в схеме).
 * Качество на иврите и доступность в регионе нужно проверить до использования.
 */
export class BedrockCohereEmbedder implements Embedder {
  private client: BedrockRuntimeClient;
  constructor(
    private modelId = process.env.BEDROCK_EMBED_MODEL ?? "cohere.embed-multilingual-v3",
    region = process.env.BEDROCK_REGION ?? process.env.AWS_REGION,
  ) {
    this.client = new BedrockRuntimeClient({ region });
  }

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 90) {
      const res = await this.client.send(
        new InvokeModelCommand({
          modelId: this.modelId,
          contentType: "application/json",
          accept: "application/json",
          body: JSON.stringify({ texts: texts.slice(i, i + 90).map((t) => t.slice(0, 2000)), input_type: "search_document", truncate: "END" }),
        }),
      );
      out.push(...(JSON.parse(new TextDecoder().decode(res.body)).embeddings as number[][]));
    }
    return out;
  }
}

/** Проставить эмбеддинги чанкам, у которых их ещё нет. pgvector идёт через raw SQL. */
export async function embedPendingChunks(db: Db, embedder: Embedder, batch = 64): Promise<number> {
  let done = 0;
  for (;;) {
    const rows = await db.$queryRaw<{ id: string; contentHe: string }[]>`
      SELECT "id", "contentHe" FROM "KbChunk" WHERE "embedding" IS NULL LIMIT ${batch}`;
    if (rows.length === 0) return done;
    const vectors = await embedder.embed(rows.map((r) => r.contentHe));
    for (let i = 0; i < rows.length; i++) {
      const literal = `[${vectors[i].join(",")}]`;
      await db.$executeRaw`UPDATE "KbChunk" SET "embedding" = ${literal}::vector WHERE "id" = ${rows[i].id}::uuid`;
    }
    done += rows.length;
  }
}
