export interface AuthUser {
  /** id пользователя в Supabase Auth = ownerId во всех таблицах RDS */
  id: string;
  email?: string;
  /** уровень проверки: aal1 = пароль/OAuth, aal2 = подтверждён второй фактор */
  aal: "aal1" | "aal2";
  amr: { method: string; timestamp?: number }[];
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
  }
}
