/** Дата из документа: только день.месяц.год в разумном диапазоне. Иначе дата не распознана. */
export function parseDocumentDate(raw: string): string | null {
  const match = raw.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().match(/^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})$/);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  let year = Number(match[3]);
  if (match[3].length === 2) year += year >= 70 ? 1900 : 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (year < 1990 || year > 2100) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`;
}

export function firstValidDate(text: string, skip?: string): string | null {
  for (const match of text.matchAll(/(\d{1,2}[./]\d{1,2}[./]\d{2,4})/g)) {
    if (skip && match[1] === skip) continue;
    const parsed = parseDocumentDate(match[1]);
    if (parsed) return parsed;
  }
  return null;
}

export function hasInvalidDateToken(text: string): boolean {
  return [...text.matchAll(/(\d{1,2}[./]\d{1,2}[./]\d{2,4})/g)].some((match) => parseDocumentDate(match[1]) === null);
}
