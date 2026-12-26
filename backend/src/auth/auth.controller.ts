import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Inject, Ip, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { z } from "zod";
import { parse } from "../common/zod";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import type { MailLang } from "./auth-mail.service";
import { CurrentUser, Public } from "./auth.decorators";
import { AuthService, SESSION_TTL_MS, type SessionTokens } from "./auth.service";
import type { AuthUser } from "./auth.types";
import { RateLimitService } from "./rate-limit.service";
import { TotpService } from "./totp.service";

const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const NewPassword = z.string().min(10).max(200);
const Credentials = z.object({ email: Email, password: z.string().min(1).max(200) });
const RegisterBody = z.object({ email: Email, password: NewPassword });
const EmailBody = z.object({ email: Email });
const TokenBody = z.object({ token: z.string().min(1).max(100) });
const ResetBody = TokenBody.extend({ password: NewPassword });
const PasswordBody = z.object({ password: z.string().min(1).max(200) });
const CodeBody = z.object({ code: z.string().trim().min(6).max(40) });

export const REFRESH_COOKIE = "pr_refresh";
const MINUTE = 60;

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly totp: TotpService,
    private readonly limits: RateLimitService,
    private readonly db: RdsPrismaService,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  @Public()
  @Post("register")
  @HttpCode(202)
  async register(@Body() body: unknown, @Ip() ip: string, @Headers("accept-language") language?: string) {
    const { email, password } = parse(RegisterBody, body);
    await this.limits.hit("register-ip", ip, 100, 60 * MINUTE);
    await this.limits.hit("register", email, 5, 60 * MINUTE);
    await this.auth.register(email, password, mailLang(language));
    return { ok: true };
  }

  @Public()
  @Post("verify-email")
  @HttpCode(200)
  async verifyEmail(@Body() body: unknown) {
    await this.auth.verifyEmail(parse(TokenBody, body).token);
    return { ok: true };
  }

  @Public()
  @Post("login")
  @HttpCode(200)
  async login(@Body() body: unknown, @Ip() ip: string, @Res({ passthrough: true }) res: Response) {
    const { email, password } = parse(Credentials, body);
    await this.limits.hit("login", `${ip}:${email}`, 10, 15 * MINUTE);
    return this.issue(res, await this.auth.login(email, password));
  }

  /** При ошибке cookie не стираем: соседняя вкладка могла только что получить новый токен. */
  @Public()
  @Post("refresh")
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.issue(res, await this.auth.refresh(refreshCookie(req)));
  }

  @Public()
  @Post("logout")
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(refreshCookie(req));
    res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Public()
  @Post("forgot-password")
  @HttpCode(202)
  async forgotPassword(@Body() body: unknown, @Ip() ip: string, @Headers("accept-language") language?: string) {
    const { email } = parse(EmailBody, body);
    await this.limits.hit("forgot-ip", ip, 100, 60 * MINUTE);
    await this.limits.hit("forgot", email, 5, 60 * MINUTE);
    await this.auth.forgotPassword(email, mailLang(language));
    return { ok: true };
  }

  @Public()
  @Post("reset-password")
  @HttpCode(200)
  async resetPassword(@Body() body: unknown) {
    const { token, password } = parse(ResetBody, body);
    await this.auth.resetPassword(token, password);
    return { ok: true };
  }

  @Get("me")
  async me(@CurrentUser() user: AuthUser) {
    const found = await this.db.user.findUnique({ where: { id: user.id }, select: { email: true, totpEnabledAt: true } });
    return { email: found?.email ?? null, totpEnabled: Boolean(found?.totpEnabledAt), mfaPassed: user.aal === "aal2" };
  }

  @Post("totp/setup")
  @HttpCode(200)
  async setupTotp(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    requireSession(user);
    const { password } = parse(PasswordBody, body);
    await this.limits.hit("totp", user.id, 10, 5 * MINUTE);
    return this.totp.setup(user.id, password);
  }

  @Post("totp/enable")
  @HttpCode(200)
  async enableTotp(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const sessionId = requireSession(user);
    const { code } = parse(CodeBody, body);
    await this.limits.hit("totp", user.id, 10, 5 * MINUTE);
    return this.totp.enable(user.id, sessionId, code);
  }

  @Post("totp/verify")
  @HttpCode(200)
  async verifyTotp(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const sessionId = requireSession(user);
    const { code } = parse(CodeBody, body);
    await this.limits.hit("totp", user.id, 10, 5 * MINUTE);
    await this.totp.stepUp(user.id, sessionId, code);
    return { ok: true };
  }

  private issue(res: Response, tokens: SessionTokens) {
    res.cookie(REFRESH_COOKIE, tokens.refreshToken, { ...this.cookieOptions(), maxAge: SESSION_TTL_MS });
    return { accessToken: tokens.accessToken };
  }

  private cookieOptions() {
    return { httpOnly: true, sameSite: "strict" as const, secure: this.cfg.APP_URL.startsWith("https:"), path: "/api/auth" };
  }
}

function refreshCookie(req: Request): string | undefined {
  const prefix = `${REFRESH_COOKIE}=`;
  return req.headers.cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix))?.slice(prefix.length);
}

function requireSession(user: AuthUser): string {
  if (!user.sessionId) throw new BadRequestException({ code: "NO_SESSION" });
  return user.sessionId;
}

function mailLang(header: string | undefined): MailLang {
  return header?.trim().toLowerCase().startsWith("ru") ? "ru" : "he";
}
