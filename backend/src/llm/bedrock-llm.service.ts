import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import type { AgentName } from "../agents/contracts";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { AgentRunService } from "./agent-run.service";
import type { LlmPort, StructuredCall } from "./llm.port";

const ENV_KEY: Record<AgentName, keyof AppConfig> = {
  router: "MODEL_ROUTER",
  interviewer: "MODEL_INTERVIEWER",
  reader: "MODEL_READER",
  expert: "MODEL_EXPERT",
  checker: "MODEL_CHECKER",
  advocate: "MODEL_ADVOCATE",
};

/**
 * Bedrock Converse + принудительный вызов инструмента (структурный ответ по схеме zod).
 * Модель каждого агента: MODEL_<AGENT> в .env (для проверяющего можно несколько через запятую).
 * Некоторые модели не принимают temperature или ограничивают maxTokens (Nova): подстраиваемся по тексту ошибки.
 */
@Injectable()
export class BedrockLlmService implements LlmPort {
  private client: BedrockRuntimeClient;
  private maxTokens = new Map<string, number>();
  private noTemperature = new Set<string>();

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly runs: AgentRunService,
  ) {
    this.client = new BedrockRuntimeClient({ region: process.env.BEDROCK_REGION ?? "eu-central-1" });
  }

  modelsFor(agent: AgentName): string[] {
    return String(this.cfg[ENV_KEY[agent]] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  }

  async structured<T>(call: StructuredCall<T>): Promise<T> {
    const model = this.modelsFor(call.agent)[0];
    if (!model) throw new Error(`для агента «${call.agent}» не задана модель (MODEL_${call.agent.toUpperCase()})`);
    return this.structuredWith(model, call);
  }

  /** Вызов конкретной модели (проверяющий с несколькими моделями вызывает каждую). */
  async structuredWith<T>(model: string, call: StructuredCall<T>): Promise<T> {
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        const { data, tokensIn, tokensOut } = await this.invoke(model, call);
        await this.runs.record({ conversationId: call.conversationId, agent: call.agent, model, tokensIn, tokensOut, latencyMs: Date.now() - started, input: call.system + call.user });
        return call.schema.parse(data);
      } catch (e) {
        const msg = String((e as Error).message ?? e);
        const lim = msg.match(/limit of (\d+)/);
        if (attempt < 3 && lim && Number(lim[1]) < (this.maxTokens.get(model) ?? 4096)) this.maxTokens.set(model, Number(lim[1]));
        else if (attempt < 3 && /temperature/i.test(msg) && !this.noTemperature.has(model)) this.noTemperature.add(model);
        else if (attempt < 1 && e instanceof z.ZodError) continue; // модель нарушила форму: одна повторная попытка
        else {
          const err = e as Error;
          if (err && typeof err.message === "string" && !err.message.startsWith("[")) err.message = `[${call.agent}: ${model}] ${err.message}`; // в логе видно, какая модель отказала
          throw err;
        }
      }
    }
  }

  private async invoke<T>(model: string, { system, user, toolName, schema }: StructuredCall<T>) {
    const maxTokens = this.maxTokens.get(model) ?? 4096;
    const res = await this.client.send(
      new ConverseCommand({
        modelId: model,
        system: [{ text: system }],
        messages: [{ role: "user", content: [{ text: user }] }],
        inferenceConfig: this.noTemperature.has(model) ? { maxTokens } : { temperature: 0, maxTokens },
        toolConfig: {
          tools: [{ toolSpec: { name: toolName, description: "Вернуть результат в заданной структуре", inputSchema: { json: z.toJSONSchema(schema) as never } } }],
          toolChoice: { tool: { name: toolName } },
        },
      }),
    );
    if (res.stopReason === "max_tokens") throw new Error("ответ модели обрезан по лимиту токенов");
    const block = res.output?.message?.content?.find((c) => c.toolUse);
    if (!block?.toolUse) throw new Error("модель не вернула структурированный ответ");
    return { data: block.toolUse.input, tokensIn: res.usage?.inputTokens ?? 0, tokensOut: res.usage?.outputTokens ?? 0 };
  }
}
