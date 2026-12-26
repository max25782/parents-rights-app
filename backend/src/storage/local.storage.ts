import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Injectable } from "@nestjs/common";
import type { AppConfig } from "../config/config";
import type { ObjectStorage, RetentionTag, UploadPost } from "./object-storage";

const KEY = /^docs\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/i;

/**
 * Файлы на диске этого сервера. Для локальной разработки, когда бакета нет.
 * Ключ только вида docs/<владелец>/<документ>, без имён файлов и без выхода из каталога.
 */
@Injectable()
export class LocalDiskStorage implements ObjectStorage {
  private readonly root: string;
  private readonly origin: string;
  private readonly links = new Map<string, { key: string; expires: number }>();

  constructor(cfg: Pick<AppConfig, "LOCAL_UPLOAD_DIR" | "PORT">) {
    this.root = path.resolve(cfg.LOCAL_UPLOAD_DIR);
    this.origin = `http://127.0.0.1:${cfg.PORT}/api`;
  }

  async createUploadPost(): Promise<UploadPost> {
    return { url: "", fields: {} };
  }

  async write(key: string, body: Buffer): Promise<void> {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body);
  }

  async head(key: string) {
    try {
      const info = await stat(this.resolve(key));
      return { size: info.size };
    } catch (error: unknown) {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    }
  }

  async read(key: string): Promise<Buffer> {
    return readFile(this.resolve(key));
  }

  async createDownloadUrl(key: string, ttlSeconds: number): Promise<string> {
    this.resolve(key);
    const token = randomUUID();
    this.links.set(token, { key, expires: Date.now() + ttlSeconds * 1000 });
    return `${this.origin}/documents/local/${token}`;
  }

  /** Ссылка из createDownloadUrl. Просроченная ссылка исчезает. */
  takeLink(token: string): string | undefined {
    const link = this.links.get(token);
    if (!link) return undefined;
    this.links.delete(token);
    if (link.expires <= Date.now()) return undefined;
    return link.key;
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
    await rm(this.tagPath(key), { force: true });
  }

  async setRetentionTag(key: string, retention: RetentionTag): Promise<void> {
    const file = this.tagPath(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, retention, "utf8");
  }

  private tagPath(key: string): string {
    return `${this.resolve(key)}.tag`;
  }

  private resolve(key: string): string {
    if (!KEY.test(key)) throw new Error("недопустимый ключ файла");
    const full = path.resolve(this.root, key);
    if (full !== this.root && !full.startsWith(`${this.root}${path.sep}`)) throw new Error("недопустимый ключ файла");
    return full;
  }
}
