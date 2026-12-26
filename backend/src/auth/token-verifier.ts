import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { APP_CONFIG, type AppConfig } from "../config/config";
import type { AuthUser } from "./auth.types";

/**
 * Проверка access-токена Supabase.
 * Есть SUPABASE_JWT_SECRET: старая схема HS256. Иначе: публичные ключи проекта (JWKS).
 */
@Injectable()
export class TokenVerifier {
  private readonly issuer: string;
  private readonly jwks?: ReturnType<typeof createRemoteJWKSet>;
  private readonly secret?: Uint8Array;

  constructor(@Inject(APP_CONFIG) cfg: AppConfig) {
    const base = cfg.SUPABASE_URL.replace(/\/$/, "");
    this.issuer = `${base}/auth/v1`;
    if (cfg.SUPABASE_JWT_SECRET) this.secret = new TextEncoder().encode(cfg.SUPABASE_JWT_SECRET);
    else this.jwks = createRemoteJWKSet(new URL(`${this.issuer}/.well-known/jwks.json`));
  }

  async verify(token: string): Promise<AuthUser> {
    let payload: JWTPayload;
    try {
      const opts = { issuer: this.issuer, audience: "authenticated" };
      payload = this.secret
        ? (await jwtVerify(token, this.secret, { ...opts, algorithms: ["HS256"] })).payload
        : (await jwtVerify(token, this.jwks!, opts)).payload;
    } catch {
      throw new UnauthorizedException({ code: "INVALID_TOKEN" });
    }
    if (!payload.sub) throw new UnauthorizedException({ code: "INVALID_TOKEN" });

    const amr = Array.isArray(payload.amr) ? (payload.amr as AuthUser["amr"]) : [];
    return {
      id: payload.sub,
      email: typeof payload.email === "string" ? payload.email : undefined,
      aal: payload.aal === "aal2" ? "aal2" : "aal1",
      amr,
    };
  }
}
