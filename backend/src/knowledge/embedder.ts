import { Injectable } from "@nestjs/common";
import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";

/** Токен для подмены в тестах: { provide: QUERY_EMBEDDER, useValue: fake }. */
export const QUERY_EMBEDDER = Symbol("QUERY_EMBEDDER");

export interface QueryEmbedder {
  embedQuery(text: string): Promise<number[]>;
}

/**
 * Cohere multilingual через Bedrock, 1024 измерения (как vector(1024) в схеме).
 * Важно: модель запроса должна совпадать с моделью, которой краулер считал чанки.
 */
@Injectable()
export class BedrockQueryEmbedder implements QueryEmbedder {
  private client = new BedrockRuntimeClient({ region: process.env.BEDROCK_REGION ?? "eu-central-1" });
  private modelId = process.env.BEDROCK_EMBED_MODEL ?? "cohere.embed-multilingual-v3";

  async embedQuery(text: string): Promise<number[]> {
    const res = await this.client.send(
      new InvokeModelCommand({
        modelId: this.modelId,
        contentType: "application/json",
        accept: "application/json",
        body: JSON.stringify({ texts: [text.slice(0, 2000)], input_type: "search_query", truncate: "END" }),
      }),
    );
    return JSON.parse(new TextDecoder().decode(res.body)).embeddings[0] as number[];
  }
}
