import { z } from "zod";

const bool = (def: "true" | "false") =>
  z
    .enum(["true", "false"])
    .default(def)
    .transform((v) => v === "true");

/** пустая строка в .env означает «не задано» */
const optional = z
  .string()
  .optional()
  .transform((v) => v || undefined);

const schema = z.object({
  PORT: z.coerce.number().default(3001),
  CORS_ORIGINS: z.string().default("http://localhost:3000"),
  RDS_DATABASE_URL: z.string().min(1),
  /// база знаний (Neon). Pooled-строка (хост с -pooler), ей пользуется приложение
  DATABASE_URL: z.string().min(1),
  /// прямое подключение к той же базе, нужно только prisma migrate
  DIRECT_URL: z.string().optional(),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  /// подпись access-токенов (HS256), не короче 32 символов
  AUTH_JWT_SECRET: z.string().min(32),
  /// шифрование секретов TOTP: 32 байта в base64 (openssl rand -base64 32). Сменить = все подключают 2FA заново
  AUTH_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, "base64").length === 32, "нужны 32 байта в base64"),
  /// локальный обход входа: только вместе с DEV_OWNER_ID. На проде оставлять false.
  ALLOW_DEV_AUTH: bool("false"),
  DEV_OWNER_ID: z.string().uuid().optional(),
  /// второй фактор для документов и удаления данных
  REQUIRE_AAL2_FOR_UPLOAD: bool("true"),
  AWS_REGION: z.string().default("il-central-1"),
  S3_BUCKET_DOCS: z.string().min(1),
  S3_KMS_KEY_ID: z.string().optional(),
  /// s3 — бакет. local — диск этого сервера, только для разработки без бакета.
  STORAGE_DRIVER: z.enum(["s3", "local"]).default("s3"),
  LOCAL_UPLOAD_DIR: z.string().min(1).default("data/uploads"),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(15),
  RETENTION_DEFAULT_DAYS: z.coerce.number().int().positive().default(30),
  /// сколько сообщений родитель может отправить за 24 часа: защита бюджета Bedrock
  DAILY_MESSAGE_LIMIT: z.coerce.number().int().positive().default(100),
  /// модель каждого агента; без неё агент не подключён и работает запасной вариант без LLM
  MODEL_ROUTER: z.string().optional(),
  MODEL_INTERVIEWER: z.string().optional(),
  MODEL_READER: z.string().optional(),
  MODEL_EXPERT: z.string().optional(),
  /// несколько моделей через запятую: берётся самый строгий вердикт
  MODEL_CHECKER: z.string().optional(),
  MODEL_ADVOCATE: z.string().optional(),
  /// рассказчик: единственный, кто говорит с родителем; без значения говорит моделью эксперта
  MODEL_TALKER: z.string().optional(),
  /// отправитель писем (SES). Нет значения = письма не отправляются, только лог
  MAIL_FROM: z.string().email().optional(),
  /// вход через Google; без обоих значений он выключен
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  /// ровно этот адрес должен быть в Authorized redirect URIs клиента Google
  GOOGLE_REDIRECT_URI: z.string().url().default("http://localhost:3001/api/auth/google/callback"),
  SES_REGION: z.string().default("eu-central-1"),
  /// адрес приложения для ссылок в письмах
  APP_URL: z.string().url().default("http://localhost:3000"),
});

export type AppConfig = z.infer<typeof schema>;
export const APP_CONFIG = Symbol("APP_CONFIG");

/** Проверяем окружение при старте: лучше упасть сразу с понятной ошибкой, чем на первом запросе. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (parsed.success && env.NODE_ENV === "production" && !parsed.data.MAIL_FROM) {
    // без отправителя ссылки подтверждения email пришлось бы писать в лог
    throw new Error("Некорректные переменные окружения:\n  MAIL_FROM: обязателен на проде");
  }
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Некорректные переменные окружения:\n${lines}`);
  }
  return parsed.data;
}
