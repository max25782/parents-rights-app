import Redis from "ioredis";
import { SignJWT } from "jose";
import { randomUUID } from "node:crypto";
import net from "node:net";
import pg from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { JWT_AUDIENCE, JWT_ISSUER } from "../src/auth/jwt.strategy";
import type { ObjectStorage, RetentionTag } from "../src/storage/object-storage";

const PG_BASE = process.env.TEST_PG_BASE ?? "postgresql://pgtest@localhost:54329";
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6390";
export const RDS_URL = `${PG_BASE}/rds_test`;
export const KB_URL = `${PG_BASE}/kb_test`;
export const JWT_SECRET = "test-secret-test-secret-test-secret-123";

/** Общие переменные окружения интеграционных тестов. */
export const TEST_ENV = {
  RDS_DATABASE_URL: RDS_URL,
  DATABASE_URL: KB_URL,
  REDIS_URL: TEST_REDIS_URL,
  AUTH_JWT_SECRET: JWT_SECRET,
  AUTH_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  S3_BUCKET_DOCS: "test-bucket",
};

async function run(url: string, sqlFile?: string) {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1500 });
  await c.connect();
  try {
    if (sqlFile) await c.query(readFileSync(path.join(__dirname, sqlFile), "utf8"));
  } finally {
    await c.end();
  }
}

/** Интеграционные тесты идут, если доступны Postgres и Redis. */
export async function servicesAvailable(): Promise<boolean> {
  try {
    await run(`${PG_BASE}/postgres`);
    const u = new URL(TEST_REDIS_URL);
    await new Promise<void>((resolve, reject) => {
      const s = net.connect(Number(u.port), u.hostname, () => (s.end(), resolve()));
      s.on("error", reject);
      s.setTimeout(1500, () => (s.destroy(), reject(new Error("timeout"))));
    });
    return true;
  } catch {
    return false;
  }
}

export async function resetDatabases() {
  const admin = new pg.Client({ connectionString: `${PG_BASE}/postgres` });
  await admin.connect();
  for (const db of ["rds_test", "kb_test"]) {
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [db]);
    if (!exists.rowCount) await admin.query(`CREATE DATABASE ${db}`);
  }
  await admin.end();
  await run(RDS_URL, "rds-schema.sql");
  await run(KB_URL, "kb-schema.sql");
  // счётчики попыток входа живут в Redis и не должны переходить между прогонами
  const redis = new Redis(TEST_REDIS_URL);
  const keys = await redis.keys("auth:rl:*");
  if (keys.length) await redis.del(keys);
  await redis.quit();
}

/** Пользователь и его сессия в тестовой базе + access-токен, как после входа. */
export async function token(sub: string, opts: { aal?: "aal1" | "aal2" } = {}) {
  const sid = randomUUID();
  const c = new pg.Client({ connectionString: RDS_URL });
  await c.connect();
  try {
    await c.query(`INSERT INTO "User" ("id","email","passwordHash","emailVerifiedAt") VALUES ($1,$2,'-',$3) ON CONFLICT ("id") DO NOTHING`, [sub, `${sub}@example.test`, new Date().toISOString()]);
    await c.query(`INSERT INTO "Session" ("id","userId","refreshHash","mfaAt","expiresAt") VALUES ($1,$2,$3,$4,$5)`, [
      sid,
      sub,
      randomUUID(),
      opts.aal === "aal2" ? new Date().toISOString() : null,
      new Date(Date.now() + 3600_000).toISOString(),
    ]);
  } finally {
    await c.end();
  }
  return new SignJWT({ sid })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(JWT_SECRET));
}

/** Хранилище в памяти вместо S3. */
export class FakeStorage implements ObjectStorage {
  objects = new Map<string, { size: number; tag: RetentionTag; bytes?: Buffer }>();
  posts: { key: string; mime: string; maxBytes: number; retention: RetentionTag }[] = [];
  failDelete = false;

  async createUploadPost(key: string, opts: { mime: string; maxBytes: number; retention: RetentionTag }) {
    this.posts.push({ key, ...opts });
    return { url: "https://fake-s3.test/bucket", fields: { key, "Content-Type": opts.mime } };
  }
  async write(key: string, body: Buffer) {
    const existing = this.objects.get(key);
    this.objects.set(key, { size: body.length, tag: existing?.tag ?? "30d", bytes: body });
  }
  /** как будто браузер загрузил файл */
  simulateUpload(key: string, size = 1234, bytes?: Buffer) {
    const p = this.posts.find((x) => x.key === key)!;
    this.objects.set(key, { size, tag: p.retention, bytes });
  }
  async read(key: string) {
    const o = this.objects.get(key);
    if (!o) throw new Error("нет объекта");
    return o.bytes ?? Buffer.alloc(0);
  }
  async head(key: string) {
    const o = this.objects.get(key);
    return o ? { size: o.size } : null;
  }
  async createDownloadUrl(key: string) {
    return `https://fake-s3.test/download/${key}`;
  }
  async delete(key: string) {
    if (this.failDelete) throw new Error("S3 недоступен");
    this.objects.delete(key);
  }
  async setRetentionTag(key: string, retention: RetentionTag) {
    const o = this.objects.get(key);
    if (o) o.tag = retention;
  }
}
