import { Controller, Get, HttpException, Inject, Ip, Logger, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { Public } from "./auth.decorators";
import { AuthService } from "./auth.service";
import { readCookie, sessionCookieOptions, setSessionCookie } from "./cookies";
import { randomToken } from "./crypto";
import { GOOGLE_CLIENT, type GoogleClient } from "./google.client";
import { RateLimitService } from "./rate-limit.service";

const STATE_COOKIE = "pr_oauth";
const STATE_TTL_MS = 10 * 60 * 1000;

/** Браузер приходит сюда переходом, а не запросом из скрипта, поэтому ответы это редиректы в приложение. */
@Controller("auth/google")
export class GoogleController {
  private readonly log = new Logger("GoogleAuth");

  constructor(
    @Inject(GOOGLE_CLIENT) private readonly google: GoogleClient | null,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly auth: AuthService,
    private readonly limits: RateLimitService,
  ) {}

  @Public()
  @Get()
  start(@Res() res: Response) {
    if (!this.google) return this.backToLogin(res, "GOOGLE_UNAVAILABLE");
    const state = randomToken();
    const verifier = randomToken();
    res.cookie(STATE_COOKIE, `${state}.${verifier}`, { ...this.stateCookieOptions(), maxAge: STATE_TTL_MS });
    res.redirect(this.google.authUrl(state, verifier));
  }

  @Public()
  @Get("callback")
  async callback(@Query("code") code: unknown, @Query("state") state: unknown, @Ip() ip: string, @Req() req: Request, @Res() res: Response) {
    const [expected, verifier] = readCookie(req, STATE_COOKIE)?.split(".") ?? [];
    res.clearCookie(STATE_COOKIE, this.stateCookieOptions());
    // state из cookie этого браузера: чужой ссылкой нельзя войти пользователя в чужой аккаунт
    if (!this.google || !expected || !verifier || state !== expected || typeof code !== "string") {
      return this.backToLogin(res, "GOOGLE_FAILED");
    }
    try {
      await this.limits.hit("google-ip", ip, 100, 60 * 60);
      const tokens = await this.auth.loginWithGoogle(await this.google.exchange(code, verifier));
      setSessionCookie(res, this.cfg, tokens.refreshToken);
      res.redirect(this.appUrl("/home"));
    } catch (error) {
      const body = error instanceof HttpException ? (error.getResponse() as { code?: string }) : undefined;
      if (!body?.code) this.log.warn(`вход через Google не удался: ${error instanceof Error ? error.message : String(error)}`);
      this.backToLogin(res, body?.code ?? "GOOGLE_FAILED");
    }
  }

  private backToLogin(res: Response, code: string) {
    res.redirect(this.appUrl(`/login#error=${encodeURIComponent(code)}`));
  }

  private appUrl(path: string) {
    return `${this.cfg.APP_URL.replace(/\/$/, "")}${path}`;
  }

  /** Lax, а не Strict: cookie должна прийти при переходе обратно с сайта Google. */
  private stateCookieOptions() {
    return { ...sessionCookieOptions(this.cfg), sameSite: "lax" as const, path: "/api/auth/google" };
  }
}
