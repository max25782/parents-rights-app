import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { hash, verify } from "argon2";
import { SignJWT } from "jose";
import type { AuthTokenKind } from "../rds/generated/client";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { AuditService } from "../privacy/audit.service";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { AuthMailService, type MailLang } from "./auth-mail.service";
import { randomToken, sha256 } from "./crypto";
import type { GoogleProfile } from "./google.client";
import { JWT_AUDIENCE, JWT_ISSUER } from "./jwt.strategy";

const HOUR = 3600 * 1000;
export const SESSION_TTL_MS = 30 * 24 * HOUR;
const TOKEN_TTL_MS: Record<AuthTokenKind, number> = { VERIFY_EMAIL: 24 * HOUR, RESET_PASSWORD: HOUR };

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
}

@Injectable()
export class AuthService {
  /** чтобы вход с неизвестным email занимал столько же времени, сколько с известным */
  private readonly dummyHash = hash(randomToken());

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly db: RdsPrismaService,
    private readonly mail: AuthMailService,
    private readonly audit: AuditService,
  ) {}

  /** Ответ всегда одинаковый: по нему нельзя узнать, зарегистрирован ли адрес. */
  async register(email: string, password: string, lang: MailLang): Promise<void> {
    const passwordHash = await hash(password);
    const existing = await this.db.user.findUnique({ where: { email } });
    if (existing?.emailVerifiedAt) return this.mail.send("exists", email, lang);
    // неподтверждённой записи пароль не меняем: иначе чужая повторная регистрация подменит его
    const user = existing ?? (await this.db.user.create({ data: { email, passwordHash } }));
    if (!existing) await this.audit.log(user.id, "account.registered", "User", user.id);
    await this.mail.send("verify", email, lang, await this.issueToken(user.id, "VERIFY_EMAIL"));
  }

  async verifyEmail(token: string): Promise<void> {
    const userId = await this.consumeToken(token, "VERIFY_EMAIL");
    await this.db.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
  }

  async login(email: string, password: string): Promise<SessionTokens> {
    const user = await this.db.user.findUnique({ where: { email } });
    const matches = await verify(user?.passwordHash ?? (await this.dummyHash), password);
    if (!user || !matches) throw new UnauthorizedException({ code: "INVALID_CREDENTIALS" });
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: "EMAIL_NOT_VERIFIED" });

    return this.startSession(user.id);
  }

  /** Вход через Google это только первый фактор: для документов всё равно нужен TOTP. */
  async loginWithGoogle(profile: GoogleProfile): Promise<SessionTokens> {
    if (!profile.emailVerified) throw new ForbiddenException({ code: "GOOGLE_EMAIL_UNVERIFIED" });
    const linked = await this.db.user.findUnique({ where: { googleSub: profile.sub } });
    return this.startSession(linked?.id ?? (await this.linkGoogle(profile)));
  }

  private async linkGoogle({ sub, email, hostedDomain }: GoogleProfile): Promise<string> {
    const existing = await this.db.user.findUnique({ where: { email } });
    if (!existing) {
      const user = await this.db.user.create({ data: { email, googleSub: sub, emailVerifiedAt: new Date() } });
      await this.audit.log(user.id, "account.registered", "User", user.id);
      return user.id;
    }
    // привязываем к старой записи, только если Google сам владеет адресом (Gmail или Workspace)
    const isAuthoritative = email.endsWith("@gmail.com") || Boolean(hostedDomain);
    if (!isAuthoritative || existing.googleSub) throw new ConflictException({ code: "ACCOUNT_EXISTS" });
    // неподтверждённую запись мог заранее создать чужой: его пароль и ссылки убираем
    const takeover = existing.emailVerifiedAt ? {} : { passwordHash: null, emailVerifiedAt: new Date() };
    await this.db.$transaction([
      this.db.user.update({ where: { id: existing.id }, data: { googleSub: sub, ...takeover } }),
      ...(existing.emailVerifiedAt
        ? []
        : [this.db.session.deleteMany({ where: { userId: existing.id } }), this.db.authToken.deleteMany({ where: { userId: existing.id } })]),
    ]);
    await this.audit.log(existing.id, "account.google-linked", "User", existing.id);
    return existing.id;
  }

  private async startSession(userId: string): Promise<SessionTokens> {
    await this.db.session.deleteMany({ where: { userId, expiresAt: { lte: new Date() } } });
    const refreshToken = randomToken();
    const session = await this.db.session.create({
      data: { userId, refreshHash: sha256(refreshToken), expiresAt: new Date(Date.now() + SESSION_TTL_MS) },
    });
    return { accessToken: await this.sign(userId, session.id), refreshToken };
  }

  /** Refresh-токен одноразовый: каждый обмен выдаёт новый. Срок сессии не продлевается. */
  async refresh(refreshToken: string | undefined): Promise<SessionTokens> {
    const invalid = () => new UnauthorizedException({ code: "INVALID_TOKEN" });
    if (!refreshToken) throw invalid();
    const oldHash = sha256(refreshToken);
    const session = await this.db.session.findUnique({ where: { refreshHash: oldHash } });
    if (!session || session.expiresAt <= new Date()) throw invalid();
    const next = randomToken();
    const rotated = await this.db.session.updateMany({ where: { id: session.id, refreshHash: oldHash }, data: { refreshHash: sha256(next) } });
    if (!rotated.count) throw invalid();
    return { accessToken: await this.sign(session.userId, session.id), refreshToken: next };
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (refreshToken) await this.db.session.deleteMany({ where: { refreshHash: sha256(refreshToken) } });
  }

  async forgotPassword(email: string, lang: MailLang): Promise<void> {
    const user = await this.db.user.findUnique({ where: { email } });
    if (user) await this.mail.send("reset", email, lang, await this.issueToken(user.id, "RESET_PASSWORD"));
  }

  /** Новый пароль закрывает все сессии. Ссылка из письма заодно подтверждает адрес. 2FA остаётся. */
  async resetPassword(token: string, password: string): Promise<void> {
    const userId = await this.consumeToken(token, "RESET_PASSWORD");
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    await this.db.$transaction([
      this.db.user.update({ where: { id: userId }, data: { passwordHash: await hash(password), emailVerifiedAt: user.emailVerifiedAt ?? new Date() } }),
      this.db.session.deleteMany({ where: { userId } }),
    ]);
    await this.audit.log(userId, "account.password-reset", "User", userId);
  }

  private sign(userId: string, sessionId: string): Promise<string> {
    return new SignJWT({ sid: sessionId })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(userId)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(new TextEncoder().encode(this.cfg.AUTH_JWT_SECRET));
  }

  private async issueToken(userId: string, kind: AuthTokenKind): Promise<string> {
    const token = randomToken();
    await this.db.$transaction([
      this.db.authToken.deleteMany({ where: { userId, kind } }),
      this.db.authToken.create({ data: { userId, kind, tokenHash: sha256(token), expiresAt: new Date(Date.now() + TOKEN_TTL_MS[kind]) } }),
    ]);
    return token;
  }

  private async consumeToken(token: string, kind: AuthTokenKind): Promise<string> {
    const found = await this.db.authToken.findUnique({ where: { tokenHash: sha256(token) } });
    const valid = found && found.kind === kind && found.expiresAt > new Date();
    // deleteMany с count: из двух одновременных запросов сработает только один
    if (!valid || !(await this.db.authToken.deleteMany({ where: { id: found.id } })).count) {
      throw new BadRequestException({ code: "INVALID_LINK" });
    }
    return found.userId;
  }
}
