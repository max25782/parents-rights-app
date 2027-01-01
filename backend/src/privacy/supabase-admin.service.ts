import { Inject, Injectable } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config";

/**
 * Заголовки для admin API. Новые секретные ключи (sb_secret_...) не JWT: их шлём только в apikey.
 * Старый service_role (JWT, начинается с eyJ) дополнительно идёт в Authorization.
 */
export function adminHeaders(key: string): Record<string, string> {
  return key.startsWith("sb_") ? { apikey: key } : { apikey: key, authorization: `Bearer ${key}` };
}

/** Удаление аккаунта в Supabase Auth. Нужен секретный ключ (sb_secret_... или старый service_role), только на сервере. */
@Injectable()
export class SupabaseAdminService {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  get configured() {
    return Boolean(this.cfg.SUPABASE_URL && this.cfg.SUPABASE_SERVICE_ROLE_KEY);
  }

  private adminUrl(userId: string): string {
    const base = this.cfg.SUPABASE_URL?.replace(/\/$/, "");
    if (!base) throw new Error("SUPABASE_URL не задан");
    return `${base}/auth/v1/admin/users/${userId}`;
  }

  /** Адрес для писем берём из Supabase Auth по id: в нашей базе адресов родителей нет. */
  async getEmail(userId: string): Promise<string | null> {
    const key = this.cfg.SUPABASE_SERVICE_ROLE_KEY;
    if (!key || !this.cfg.SUPABASE_URL) return null;
    const res = await fetch(this.adminUrl(userId), { headers: adminHeaders(key) });
    if (!res.ok) return null;
    const body = (await res.json()) as { email?: string };
    return body.email ?? null;
  }

  async deleteUser(userId: string): Promise<void> {
    const key = this.cfg.SUPABASE_SERVICE_ROLE_KEY;
    if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY не задан");
    const res = await fetch(this.adminUrl(userId), {
      method: "DELETE",
      headers: adminHeaders(key),
    });
    if (!res.ok && res.status !== 404) throw new Error(`Supabase вернул ${res.status}`);
  }
}
