export interface AuthUser {
  /** User.id = ownerId во всех таблицах RDS */
  id: string;
  email?: string;
  /** уровень проверки: aal1 = только пароль, aal2 = подтверждён второй фактор */
  aal: "aal1" | "aal2";
  /** нет только у локального обхода dev-local */
  sessionId?: string;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
  }
}
