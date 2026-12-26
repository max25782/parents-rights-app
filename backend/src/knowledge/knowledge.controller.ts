import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query } from "@nestjs/common";
import { KnowledgeService } from "./knowledge.service";

/**
 * Отладочные эндпоинты. Закрыт глобальным AuthGuard (Supabase JWT).
 * Агенты внутри бэкенда используют KnowledgeService напрямую, а не через HTTP.
 */
@Controller("knowledge")
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  /** body: { facts: { child_age_years: 8, diagnosis: "adhd", residence: "haifa" } } */
  @Post("assess")
  async assess(@Body() body: { facts?: Record<string, unknown>; residence?: string }) {
    if (!body?.facts || typeof body.facts !== "object") throw new BadRequestException("нужен объект facts");
    return this.knowledge.assess(body.facts, body.residence);
  }

  @Post("next-questions")
  async nextQuestions(@Body() body: { facts?: Record<string, unknown>; residence?: string }) {
    return { missingFacts: await this.knowledge.nextQuestions(body?.facts ?? {}, body?.residence) };
  }

  @Get("benefits/:slug")
  async one(@Param("slug") slug: string) {
    const b = await this.knowledge.getBySlug(slug);
    if (!b) throw new NotFoundException();
    return b;
  }

  @Get("search")
  async search(@Query("q") q: string, @Query("residence") residence?: string, @Query("limit") limit?: string) {
    if (!q?.trim()) throw new BadRequestException("нужен параметр q");
    return this.knowledge.search(q, { residence, limit: limit ? Number(limit) : undefined });
  }
}
