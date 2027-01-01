import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import { CurrentUser, RequireStrongAuth } from "../auth/auth.decorators";
import type { AuthUser } from "../auth/auth.types";
import { parse } from "../common/zod";
import { ConversationsService } from "./conversations.service";

const CreateBody = z.object({ childId: z.string().uuid().optional() });
const SendBody = z.object({ text: z.string().trim().min(1).max(4000) });

@Controller("conversations")
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.conversations.create(user.id, parse(CreateBody, body ?? {}).childId);
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.conversations.list(user.id);
  }

  @Get(":id/messages")
  messages(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Headers("accept-language") lang?: string) {
    return this.conversations.messages(user.id, id, lang);
  }

  @Post(":id/messages")
  send(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.conversations.send(user.id, id, parse(SendBody, body).text);
  }

  /** Документ прочитан: бот сам объясняет его в чате (разбор эксперта, голос рассказчика). Пусто, если уже объяснял. */
  @Post(":id/documents/:documentId/announce")
  @RequireStrongAuth()
  announce(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Param("documentId", ParseUUIDPipe) documentId: string) {
    return this.conversations.announceDocument(user.id, id, documentId);
  }

  /**
   * То же, но потоком (SSE): сначала события status («смотрю в базе…»), затем messages и done.
   * Ошибки до начала работы (404, лимит) приходят обычным HTTP-ответом.
   */
  @Post(":id/messages/stream")
  async stream(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown, @Res() res: Response) {
    const text = parse(SendBody, body).text;
    let started = false;
    const write = (event: string, data: unknown) => {
      if (!started) {
        started = true;
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      }
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    try {
      const messages = await this.conversations.send(user.id, id, text, (e) => write("status", e));
      write("messages", messages);
      write("done", {});
    } catch (e) {
      if (!started) throw e;
      write("error", { code: "FAILED" });
    }
    res.end();
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    await this.conversations.remove(user.id, id);
  }
}
