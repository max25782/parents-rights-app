import { SignJWT } from "jose";
import net from "node:net";
import pg from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ObjectStorage, RetentionTag } from "../src/storage/object-storage";

const PG_BASE = process.env.TEST_PG_BASE ?? "postgresql://pgtest@localhost:54329";
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6390";
export const RDS_URL = `${PG_BASE}/rds_test`;
export const KB_URL = `${PG_BASE}/kb_test`;
export const JWT_SECRET = "test-secret-test-secret-test-secret-123";
export const SUPABASE_URL = "https://test-project.supabase.co";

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
}

export async function token(sub: string, opts: { aal?: "aal1" | "aal2"; amr?: object[] } = {}) {
  return new SignJWT({ aal: opts.aal ?? "aal1", amr: opts.amr ?? [{ method: "password" }], email: `${sub}@example.test` })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setIssuer(`${SUPABASE_URL}/auth/v1`)
    .setAudience("authenticated")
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
