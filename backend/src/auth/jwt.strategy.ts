import { Inject, Injectable } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import type { AuthUser } from "./auth.types";

export const JWT_ISSUER = "parents-rights";
export const JWT_AUDIENCE = "parents-rights-api";

/** Проверяет access-токен и что его сессия ещё жива: выход и удаление аккаунта действуют сразу. */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    @Inject(APP_CONFIG) cfg: AppConfig,
    private readonly db: RdsPrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: cfg.AUTH_JWT_SECRET,
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
  }

  async validate(payload: { sub?: string; sid?: string }): Promise<AuthUser | null> {
    if (!payload.sub || !payload.sid) return null;
    const session = await this.db.session.findUnique({ where: { id: payload.sid }, include: { user: { select: { email: true } } } });
    if (!session || session.userId !== payload.sub || session.expiresAt <= new Date()) return null;
    return {
      id: session.userId,
      email: session.user.email,
      aal: session.mfaAt && Date.now() - session.mfaAt.getTime() < MFA_TTL_MS ? "aal2" : "aal1",
      sessionId: session.id,
    };
  }
}

/** Сколько действует пройденный второй фактор. */
export const MFA_TTL_MS = 12 * 3600 * 1000;
