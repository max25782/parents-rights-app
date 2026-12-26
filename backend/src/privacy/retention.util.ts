import type { RetentionMode } from "../rds/generated/client";

export interface RetentionSettings {
  retentionMode: RetentionMode;
  keepUntil: Date | null;
}

export const DEFAULT_SETTINGS: RetentionSettings = { retentionMode: "DEFAULT_30D", keepUntil: null };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Когда объект нужно удалить. null = автоматически не удалять (только по выбору родителя).
 * from: момент создания документа или последнего сообщения в чате.
 */
export function computeExpiry(settings: RetentionSettings, from: Date, defaultDays = 30): Date | null {
  switch (settings.retentionMode) {
    case "FOREVER":
      return null;
    case "UNTIL_DATE":
      return settings.keepUntil;
    default:
      return new Date(from.getTime() + defaultDays * DAY_MS);
  }
}

/** Тег для S3: lifecycle бакета удаляет только объекты со значением 30d. */
export function tagFor(settings: RetentionSettings): "30d" | "keep" {
  return settings.retentionMode === "DEFAULT_30D" ? "30d" : "keep";
}

export { DAY_MS };
