import { Injectable, Logger } from "@nestjs/common";
import { createHash } from "node:crypto";
import { RdsPrismaService } from "../rds/rds-prisma.service";

/** Учёт вызовов модели: агент, модель, токены, время, хэш входа. Содержимого запросов и ответов здесь нет. */
@Injectable()
export class AgentRunService {
  private readonly log = new Logger(AgentRunService.name);
  constructor(private readonly db: RdsPrismaService) {}

  async record(r: { conversationId?: string; agent: string; model: string; tokensIn: number; tokensOut: number; latencyMs: number; input: string }) {
    try {
      await this.db.agentRun.create({
        data: {
          conversationId: r.conversationId,
          agent: r.agent,
          model: r.model,
          tokensIn: r.tokensIn,
          tokensOut: r.tokensOut,
          latencyMs: r.latencyMs,
          inputHash: createHash("sha256").update(r.input).digest("hex").slice(0, 32),
        },
      });
    } catch (e) {
      this.log.warn(`не записан AgentRun: ${(e as Error).message}`); // учёт не должен ронять ответ родителю
    }
  }
}
