import { apiLang } from "@/i18n/lang";
import { ApiError, errorCode, fail } from "@/lib/api-error";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001/api";
/** Локальный обход входа (бэкенд: ALLOW_DEV_AUTH). Без этой переменной работает настоящий вход. */
const DEV_TOKEN = process.env.NEXT_PUBLIC_DEV_TOKEN || undefined;
const LOOPBACK = ["localhost", "127.0.0.1"];

export interface Me {
  email: string | null;
  hasPassword: boolean;
  totpEnabled: boolean;
  mfaPassed: boolean;
}

export interface TotpSetup {
  secret: string;
  otpauthUrl: string;
  qr: string;
}

/** access-токен живёт только в памяти; долгий токен лежит в httpOnly cookie и скрипту не виден */
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;

export function apiBase(): string {
  if (typeof window === "undefined") return API_URL;
  const url = new URL(API_URL);
  // localhost и 127.0.0.1 для браузера разные сайты: cookie сессии иначе не уйдёт
  if (LOOPBACK.includes(url.hostname) && LOOPBACK.includes(window.location.hostname)) url.hostname = window.location.hostname;
  return url.toString().replace(/\/$/, "");
}

/** fetch с входом: подставляет токен, обновляет его и ведёт на вход или 2FA, если нужно. */
export async function authFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const send = () => {
    const headers = new Headers(init.headers);
    headers.set("Accept-Language", apiLang());
    const token = DEV_TOKEN ?? accessToken;
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(url, { ...init, headers });
  };
  if (DEV_TOKEN) return send();

  if (!accessToken) await refresh();
  let res = await send();
  if (res.status === 401 && (await refresh())) res = await send();
  if (res.status === 401) leaveTo("/login");
  if (res.status === 403 && errorCode(await res.clone().json().catch(() => null)) === "MFA_REQUIRED") {
    leaveTo(`/security?next=${encodeURIComponent(window.location.pathname)}`);
  }
  return res;
}

/** Переход, а не fetch: дальше браузер идёт на страницу Google и возвращается с cookie сессии. */
export function startGoogleLogin(): void {
  window.location.assign(new URL(`${apiBase()}/auth/google`, window.location.origin));
}

export async function register(email: string, password: string): Promise<void> {
  await post("/auth/register", { email, password });
}

export async function verifyEmail(token: string): Promise<void> {
  await post("/auth/verify-email", { token });
}

export async function login(email: string, password: string): Promise<void> {
  const res = await post("/auth/login", { email, password });
  accessToken = ((await res.json()) as { accessToken: string }).accessToken;
}

export async function logout(): Promise<void> {
  await post("/auth/logout", {});
  accessToken = null;
  sessionStorage.clear();
  leaveTo("/");
}

export async function forgotPassword(email: string): Promise<void> {
  await post("/auth/forgot-password", { email });
}

export async function resetPassword(token: string, password: string): Promise<void> {
  await post("/auth/reset-password", { token, password });
}

export async function getMe(): Promise<Me> {
  const res = await authFetch(`${apiBase()}/auth/me`);
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<Me>;
}

export async function setupTotp(password?: string): Promise<TotpSetup> {
  return (await postSigned("/auth/totp/setup", { password })).json() as Promise<TotpSetup>;
}

export async function enableTotp(code: string): Promise<string[]> {
  const res = await postSigned("/auth/totp/enable", { code });
  return ((await res.json()) as { recoveryCodes: string[] }).recoveryCodes;
}

export async function verifyTotp(code: string): Promise<void> {
  await postSigned("/auth/totp/verify", { code });
}

/** Полная загрузка страницы, а не router.push: так не остаётся сохранённое состояние прошлого пользователя. */
export function leaveTo(path: string): void {
  window.location.replace(new URL(path, window.location.origin));
}

function refresh(): Promise<boolean> {
  const attempt = async () => {
    const res = await fetch(`${apiBase()}/auth/refresh`, { method: "POST", credentials: "include" });
    if (res.status === 401) return false;
    if (!res.ok) throw await fail(res);
    accessToken = ((await res.json()) as { accessToken: string }).accessToken;
    return true;
  };
  refreshing ??= attempt()
    // соседняя вкладка могла обменять токен раньше нас: ждём новую cookie и пробуем ещё раз
    .then((ok) => ok || new Promise((resolve) => setTimeout(resolve, 300)).then(attempt))
    .then((ok) => {
      if (!ok) accessToken = null;
      return ok;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

async function post(path: string, body: object): Promise<Response> {
  const res = await fetch(`${apiBase()}${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", "Accept-Language": apiLang() },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await fail(res);
  return res;
}

async function postSigned(path: string, body: object): Promise<Response> {
  if (DEV_TOKEN) throw new ApiError(400, "", "NO_SESSION");
  const res = await authFetch(`${apiBase()}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw await fail(res);
  return res;
}
