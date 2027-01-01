import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, RequireStrongAuth } from "../auth/auth.decorators";
import type { AuthUser } from "../auth/auth.types";
import { parse } from "../common/zod";
import { ChildrenService } from "./children.service";

const BirthDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .transform((s) => new Date(`${s}T00:00:00Z`))
  .refine((d) => !Number.isNaN(d.getTime()) && d.getTime() <= Date.now() && d.getTime() > Date.now() - 30 * 365.25 * 86_400_000, "дата рождения: не в будущем и не старше 30 лет");
const Nickname = z.string().trim().min(1).max(40);
const Facts = z.record(z.string(), z.unknown());
const CreateBody = z.object({ nickname: Nickname, birthDate: BirthDate, facts: Facts.optional() });
const UpdateBody = z.object({ nickname: Nickname.optional(), birthDate: BirthDate.optional(), facts: Facts.optional(), clearFacts: z.boolean().optional(), replaceFacts: z.boolean().optional() });
const DiagnosisBody = z.object({ code: z.string().regex(/^[a-z][a-z_]{1,39}$/, "латиница и _, например adhd"), name: z.string().trim().max(80).optional() });

@Controller("children")
export class ChildrenController {
  constructor(private readonly children: ChildrenService) {}

  @Post()
  create(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.children.create(u.id, parse(CreateBody, body));
  }
  @Get()
  list(@CurrentUser() u: AuthUser) {
    return this.children.list(u.id);
  }
  @Get(":id")
  get(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.children.get(u.id, id);
  }
  @Patch(":id")
  update(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.children.update(u.id, id, parse(UpdateBody, body));
  }
  @Delete(":id/memory")
  @RequireStrongAuth()
  forget(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.children.forget(u.id, id);
  }
  @Delete(":id")
  @HttpCode(204)
  async remove(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    await this.children.remove(u.id, id);
  }
  @Post(":id/diagnoses")
  addDiagnosis(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.children.addDiagnosis(u.id, id, parse(DiagnosisBody, body));
  }
  @Delete(":id/diagnoses/:diagnosisId")
  @HttpCode(204)
  async removeDiagnosis(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Param("diagnosisId", ParseUUIDPipe) did: string) {
    await this.children.removeDiagnosis(u.id, id, did);
  }
}
