import { Body, Controller, Delete, Get, HttpCode, Inject, Put } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, RequireStrongAuth } from "../auth/auth.decorators";
import type { AuthUser } from "../auth/auth.types";
import { parse } from "../common/zod";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { DeletionService } from "./deletion.service";
import { RetentionService } from "./retention.service";

const RetentionBody = z.object({
  mode: z.enum(["DEFAULT_30D", "UNTIL_DATE", "FOREVER"]),
  keepUntil: z.coerce.date().optional(),
  /** родитель должен сам подтвердить, что согласен хранить дольше 30 дней */
  consent: z.boolean().default(false),
});
const DeleteBody = z.object({ confirm: z.literal("DELETE") });

@Controller("privacy")
export class PrivacyController {
  constructor(
    private readonly retention: RetentionService,
    private readonly deletion: DeletionService,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  @Get("retention")
  async getRetention(@CurrentUser() user: AuthUser) {
    const s = await this.retention.getSettings(user.id);
    return { mode: s.retentionMode, keepUntil: s.keepUntil, consentAt: s.consentAt, defaultDays: this.cfg.RETENTION_DEFAULT_DAYS };
  }

  @Put("retention")
  async setRetention(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const b = parse(RetentionBody, body);
    const s = await this.retention.setMode(user.id, { mode: b.mode, keepUntil: b.keepUntil, consent: b.consent });
    return { mode: s.retentionMode, keepUntil: s.keepUntil, consentAt: s.consentAt, defaultDays: this.cfg.RETENTION_DEFAULT_DAYS };
  }

  /** Удалить все данные и аккаунт. Тело {"confirm":"DELETE"} защищает от случайного вызова. */
  @Delete("my-data")
  @HttpCode(200)
  @RequireStrongAuth()
  deleteMyData(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    parse(DeleteBody, body);
    return this.deletion.deleteEverything(user.id);
  }
}
