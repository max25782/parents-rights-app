import { createParamDecorator, ExecutionContext, SetMetadata } from "@nestjs/common";
import type { Request } from "express";
import type { AuthUser } from "./auth.types";

export const IS_PUBLIC = "isPublic";
export const REQUIRE_STRONG_AUTH = "requireStrongAuth";

/** Эндпоинт без входа (например, /health). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Требует подтверждённого второго фактора (правило «MFA перед загрузкой документов»). */
export const RequireStrongAuth = () => SetMetadata(REQUIRE_STRONG_AUTH, true);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest<Request>().user!;
});
