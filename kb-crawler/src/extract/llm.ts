import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { z } from "zod";

export interface StructuredRequest {
  system: string;
  user: string;
  toolName: string;
  schema: z.ZodType;
}

/** Модель отвечает строго структурой. Валидацию схемы делает вызывающий код. */
export interface LlmClient {
  extractStructured(req: StructuredRequest): Promise<unknown>;
}

/**
 * Bedrock Converse + принудительный вызов инструмента: так модель возвращает JSON по схеме.
 * Модель и регион задаются через окружение; доступность Claude в нужном регионе проверить в консоли.
 */
export class BedrockLlm implements LlmClient {
  private client: BedrockRuntimeClient;

  constructor(
    private modelId = process.env.BEDROCK_EXTRACT_MODEL ?? "",
    region = process.env.BEDROCK_REGION ?? process.env.AWS_REGION,
  ) {
    if (!this.modelId) throw new Error("BEDROCK_EXTRACT_MODEL не задан (id модели или inference profile)");
    this.client = new BedrockRuntimeClient({ region });
  }

  private maxTokens = Number(process.env.LLM_MAX_TOKENS ?? 16000);
  private noTemperature = false;

  /** Некоторые модели отвергают temperature или ограничивают maxTokens (Nova: 10000). Подстраиваемся по тексту ошибки и повторяем. */
  async extractStructured(req: StructuredRequest): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.call(req);
      } catch (e) {
        const msg = String((e as Error).message ?? e);
        const lim = msg.match(/limit of (\d+)/);
        if (attempt < 3 && lim && Number(lim[1]) < this.maxTokens) this.maxTokens = Number(lim[1]);
        else if (attempt < 3 && /temperature/i.test(msg) && !this.noTemperature) this.noTemperature = true;
        else throw e;
      }
    }
  }

  private async call({ system, user, toolName, schema }: StructuredRequest): Promise<unknown> {
    const res = await this.client.send(
      new ConverseCommand({
        modelId: this.modelId,
        system: [{ text: system }],
        messages: [{ role: "user", content: [{ text: user }] }],
        inferenceConfig: this.noTemperature ? { maxTokens: this.maxTokens } : { temperature: 0, maxTokens: this.maxTokens },
        toolConfig: {
          tools: [
            {
              toolSpec: {
                name: toolName,
                description: "Вернуть результат извлечения в заданной структуре",
                inputSchema: { json: z.toJSONSchema(schema) as never },
              },
            },
          ],
          toolChoice: { tool: { name: toolName } },
        },
      }),
    );
    // обрыв по лимиту токенов даёт пустой или неполный ввод инструмента: лучше упасть с понятной причиной
    if (res.stopReason === "max_tokens") throw new Error("ответ модели обрезан по лимиту токенов: разбейте страницу на меньшие пачки");
    const block = res.output?.message?.content?.find((c) => c.toolUse);
    if (!block?.toolUse) throw new Error("модель не вернула структурированный ответ");
    return block.toolUse.input;
  }
}

/** Для тестов и сухих прогонов. */
export class MockLlm implements LlmClient {
  calls: StructuredRequest[] = [];
  constructor(private handler: (req: StructuredRequest) => unknown) {}
  async extractStructured(req: StructuredRequest) {
    this.calls.push(req);
    return this.handler(req);
  }
}
