import { ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthGuard as PassportAuthGuard } from "@nestjs/passport";
import type { Request } from "express";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { IS_PUBLIC, REQUIRE_STRONG_AUTH } from "./auth.decorators";
import type { AuthUser } from "./auth.types";

/** Глобальный guard: всё закрыто, кроме @Public(). Заодно проверяет @RequireStrongAuth(). */
@Injectable()
export class AuthGuard extends PassportAuthGuard("jwt") {
  constructor(
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {
    super();
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const [scheme, token] = (req.headers.authorization ?? "").split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !token) throw new UnauthorizedException({ code: "NO_TOKEN" });

    // dev-local is accepted only when ALLOW_DEV_AUTH is set. Production must leave it off.
    if (this.cfg.ALLOW_DEV_AUTH && this.cfg.DEV_OWNER_ID && token === "dev-local") {
      req.user = { id: this.cfg.DEV_OWNER_ID, aal: "aal1" };
      return true;
    }

    await super.canActivate(ctx);

    if (this.reflector.getAllAndOverride<boolean>(REQUIRE_STRONG_AUTH, targets) && this.cfg.REQUIRE_AAL2_FOR_UPLOAD) {
      if (req.user?.aal !== "aal2") throw new ForbiddenException({ code: "MFA_REQUIRED" });
    }
    return true;
  }

  handleRequest<T = AuthUser>(error: unknown, user: T | false | null): T {
    if (error) throw error; // например, база недоступна: это 500, а не «плохой токен»
    if (!user) throw new UnauthorizedException({ code: "INVALID_TOKEN" });
    return user;
  }
}
