import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { IS_PUBLIC, REQUIRE_STRONG_AUTH } from "./auth.decorators";
import type { AuthUser } from "./auth.types";
import { TokenVerifier } from "./token-verifier";

/** Достаточно ли сильный вход. Вход через OAuth засчитываем только если это явно разрешено в настройках. */
export function isStrongAuth(user: AuthUser, cfg: Pick<AppConfig, "ALLOW_OAUTH_WITHOUT_AAL2">): boolean {
  if (user.aal === "aal2") return true;
  return cfg.ALLOW_OAUTH_WITHOUT_AAL2 && user.amr.some((a) => a.method === "oauth");
}

/** Глобальный guard: всё закрыто, кроме @Public(). Заодно проверяет @RequireStrongAuth(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: TokenVerifier,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization ?? "";
    const [scheme, token] = header.split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !token) throw new UnauthorizedException({ code: "NO_TOKEN" });

    // dev-local is accepted only when ALLOW_DEV_AUTH is set. Production must leave it off.
    if (this.cfg.ALLOW_DEV_AUTH && this.cfg.DEV_OWNER_ID && token === "dev-local") {
      req.user = { id: this.cfg.DEV_OWNER_ID, aal: "aal1", amr: [] };
      return true;
    }

    req.user = await this.verifier.verify(token);

    if (this.reflector.getAllAndOverride<boolean>(REQUIRE_STRONG_AUTH, targets) && this.cfg.REQUIRE_AAL2_FOR_UPLOAD) {
      if (!isStrongAuth(req.user, this.cfg)) throw new ForbiddenException({ code: "MFA_REQUIRED" });
    }
    return true;
  }
}
