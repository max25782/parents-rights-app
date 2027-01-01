import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import type { AgentName } from "../agents/contracts";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { AgentRunService } from "./agent-run.service";
import type { LlmPort, StructuredCall, ToolLoopCall } from "./llm.port";

const ENV_KEY: Record<AgentName, keyof AppConfig> = {
  router: "MODEL_ROUTER",
  interviewer: "MODEL_INTERVIEWER",
  reader: "MODEL_READER",
  expert: "MODEL_EXPERT",
  checker: "MODEL_CHECKER",
  advocate: "MODEL_ADVOCATE",
  talker: "MODEL_TALKER",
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
    const own = String(this.cfg[ENV_KEY[agent]] ?? "");
    // рассказчик без своей модели говорит моделью эксперта: язык и стиль важнее экономии
    const raw = agent === "talker" && !own.trim() ? String(this.cfg.MODEL_EXPERT ?? "") : own;
    const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
    return agent === "talker" ? list.slice(0, 1) : list;
  }

  /**
   * Агент с инструментами поверх Converse: модель вызывает инструменты (поиск, открыть раздел), мы выполняем их и возвращаем результат,
   * пока она не вызовет завершающий инструмент. На последнем раунде завершение принудительное. Бюджет токенов и раундов ограничен.
   */
  async toolLoop<T>(call: ToolLoopCall<T>): Promise<T> {
    const model = this.modelsFor(call.agent)[0];
    if (!model) throw new Error(`для агента «${call.agent}» не задана модель (MODEL_${call.agent.toUpperCase()})`);
    const started = Date.now();
    let tokensIn = 0;
    let tokensOut = 0;
    const specs = [
      ...call.tools.map((t) => ({ toolSpec: { name: t.name, description: t.description, inputSchema: { json: z.toJSONSchema(t.schema) as never } } })),
      { toolSpec: { name: call.finalTool.name, description: "Завершить работу: вернуть итоговый результат в заданной структуре", inputSchema: { json: z.toJSONSchema(call.finalTool.schema) as never } } },
    ];
    const messages: unknown[] = [{ role: "user", content: [{ text: call.user }] }];
    for (let step = 0; step <= call.maxSteps; step++) {
      const forceFinal = step === call.maxSteps;
      const res = await this.converse(model, {
        system: [{ text: call.system }],
        messages,
        toolConfig: { tools: specs, toolChoice: forceFinal ? { tool: { name: call.finalTool.name } } : { auto: {} } },
      });
      tokensIn += res.usage?.inputTokens ?? 0;
      tokensOut += res.usage?.outputTokens ?? 0;
      if (res.stopReason === "max_tokens") throw new Error("ответ модели обрезан по лимиту токенов");
      const content = res.output?.message?.content ?? [];
      const uses = content.filter((c) => c.toolUse);
      const fin = uses.find((c) => c.toolUse?.name === call.finalTool.name);
      if (fin?.toolUse) {
        await this.runs.record({ conversationId: call.conversationId, agent: call.agent, model, tokensIn, tokensOut, latencyMs: Date.now() - started, input: call.system + call.user });
        return call.finalTool.schema.parse(fin.toolUse.input);
      }
      messages.push({ role: "assistant", content });
      if (!uses.length) {
        messages.push({ role: "user", content: [{ text: `Заверши работу: вызови инструмент ${call.finalTool.name}.` }] });
        continue;
      }
      const results = [];
      for (const u of uses) {
        const tool = call.tools.find((t) => t.name === u.toolUse?.name);
        let text: string;
        try {
          text = tool ? await tool.run(tool.schema.parse(u.toolUse?.input)) : "такого инструмента нет";
        } catch (e) {
          text = `ошибка инструмента: ${String((e as Error).message ?? e).slice(0, 200)}`;
        }
        results.push({ toolResult: { toolUseId: u.toolUse?.toolUseId, content: [{ text: text.slice(0, 20_000) }] } });
      }
      messages.push({ role: "user", content: results });
    }
    throw new Error("агент не завершил работу за отведённое число шагов");
  }

  /** Один вызов Converse с подстройкой под модель (temperature, лимит токенов), как в structuredWith. */
  private async converse(model: string, params: { system: unknown; messages: unknown[]; toolConfig: unknown }) {
    for (let attempt = 0; ; attempt++) {
      const maxTokens = this.maxTokens.get(model) ?? 4096;
      try {
        return await this.client.send(
          new ConverseCommand({
            modelId: model,
            system: params.system as never,
            messages: params.messages as never,
            inferenceConfig: this.noTemperature.has(model) ? { maxTokens } : { temperature: 0, maxTokens },
            toolConfig: params.toolConfig as never,
          }),
        );
      } catch (e) {
        const msg = String((e as Error).message ?? e);
        const lim = msg.match(/limit of (\d+)/);
        if (attempt < 3 && lim && Number(lim[1]) < maxTokens) this.maxTokens.set(model, Number(lim[1]));
        else if (attempt < 3 && /temperature/i.test(msg) && !this.noTemperature.has(model)) this.noTemperature.add(model);
        else throw e;
      }
    }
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
