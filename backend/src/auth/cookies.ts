import type { Request, Response } from "express";
import type { AppConfig } from "../config/config";
import { SESSION_TTL_MS } from "./auth.service";

export const REFRESH_COOKIE = "pr_refresh";

export function sessionCookieOptions(cfg: AppConfig) {
  return { httpOnly: true, sameSite: "strict" as const, secure: cfg.APP_URL.startsWith("https:"), path: "/api/auth" };
}

export function setSessionCookie(res: Response, cfg: AppConfig, refreshToken: string): void {
  res.cookie(REFRESH_COOKIE, refreshToken, { ...sessionCookieOptions(cfg), maxAge: SESSION_TTL_MS });
}

export function readCookie(req: Request, name: string): string | undefined {
  const prefix = `${name}=`;
  return req.headers.cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix))?.slice(prefix.length);
}
