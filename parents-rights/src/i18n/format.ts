import { localeOf, type Lang } from "@/i18n/lang";

export function formatNumber(value: number, lang: Lang): string {
  return new Intl.NumberFormat(localeOf(lang)).format(value);
}

export function formatShekels(value: number, lang: Lang): string {
  const number = new Intl.NumberFormat(localeOf(lang), { maximumFractionDigits: 2 }).format(value);
  return `${number} ₪`;
}

export function formatDate(value: string, lang: Lang): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(localeOf(lang), { day: "numeric", month: "long", year: "numeric" }).format(date);
}

export function formatAmount(value: unknown, lang: Lang): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return formatShekels(value, lang);
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  if (/^\d+(?:[.,]\d+)?$/.test(trimmed)) {
    const number = Number(trimmed.replace(",", "."));
    if (Number.isFinite(number)) return formatShekels(number, lang);
  }
  return trimmed;
}

export function pickText(lang: Lang, he: unknown, ru: unknown): string | null {
  const primary = lang === "he" ? he : ru;
  const secondary = lang === "he" ? ru : he;
  if (typeof primary === "string" && primary.trim()) return primary.trim();
  if (typeof secondary === "string" && secondary.trim()) return secondary.trim();
  return null;
}
