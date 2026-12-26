import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../auth/auth.decorators";
import type { AuthUser } from "../auth/auth.types";
import { parse } from "../common/zod";
import { AppealsService } from "./appeals.service";

const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .transform((s) => new Date(`${s}T00:00:00Z`))
  .refine((d) => !Number.isNaN(d.getTime()), "неверная дата");
const CreateBody = z.object({
  childId: z.string().uuid().optional(),
  benefitSlug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).optional(),
  refusalDocumentId: z.string().uuid().optional(),
  deadline: Day.optional(),
});
const UpdateBody = z.object({ status: z.enum(["DRAFTING", "READY", "SUBMITTED", "CLOSED"]).optional(), deadline: Day.nullable().optional() });
const ManualDraftBody = z.object({ text: z.string().trim().min(1).max(20_000) });

@Controller("appeals")
export class AppealsController {
  constructor(private readonly appeals: AppealsService) {}

  @Post()
  create(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.appeals.create(u.id, parse(CreateBody, body ?? {}));
  }
  @Get()
  list(@CurrentUser() u: AuthUser) {
    return this.appeals.list(u.id);
  }
  @Get(":id")
  get(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.appeals.get(u.id, id);
  }
  @Patch(":id")
  update(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.appeals.update(u.id, id, parse(UpdateBody, body));
  }
  @Delete(":id")
  @HttpCode(204)
  async remove(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    await this.appeals.remove(u.id, id);
  }
  /** Подготовить черновик агентами (адвокат + проверяющий). */
  @Post(":id/drafts")
  generate(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.appeals.generateDraft(u.id, id);
  }
  /** Сохранить текст, который родитель поправил сам. */
  @Post(":id/drafts/manual")
  manual(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.appeals.saveManualDraft(u.id, id, parse(ManualDraftBody, body).text);
  }
}
