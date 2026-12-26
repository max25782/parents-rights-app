/** Что бэкенду нужно от хранилища файлов. Боевая реализация: S3. В тестах подменяется. */
export const OBJECT_STORAGE = Symbol("OBJECT_STORAGE");

/**
 * Тег срока хранения на объекте. Lifecycle-правило бакета удаляет через 31 день только объекты с retention=30d.
 * Родитель выбрал хранить дольше: тег меняется на keep, дальше удаляет наш Sweeper по expiresAt.
 */
export type RetentionTag = "30d" | "keep";

export interface UploadPost {
  url: string;
  fields: Record<string, string>;
}

export interface ObjectStorage {
  createUploadPost(key: string, opts: { mime: string; maxBytes: number; retention: RetentionTag }): Promise<UploadPost>;
  /** Прямая запись, когда файл пришёл на сам сервер, а не в бакет. */
  write(key: string, body: Buffer): Promise<void>;
  head(key: string): Promise<{ size: number } | null>;
  /** Содержимое файла для читающего агента. Хранить его на диске или в логах нельзя. */
  read(key: string): Promise<Buffer>;
  createDownloadUrl(key: string, ttlSeconds: number): Promise<string>;
  delete(key: string): Promise<void>;
  setRetentionTag(key: string, retention: RetentionTag): Promise<void>;
}
