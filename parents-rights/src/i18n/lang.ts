export type Lang = "he" | "ru";

export const LANG_COOKIE = "lang";
export const LANG_STORAGE = "parents-rights-lang";

let currentLang: Lang = "he";

export function apiLang(): Lang {
  return currentLang;
}

export function setApiLang(lang: Lang): void {
  currentLang = lang;
}

export function isLang(value: string | null | undefined): value is Lang {
  return value === "he" || value === "ru";
}

export function langFromTag(tag: string | null | undefined): Lang | null {
  if (!tag) return null;
  const base = tag.toLowerCase().split("-")[0];
  if (base === "he" || base === "iw") return "he";
  if (base === "ru") return "ru";
  return null;
}

export function langFromAccept(header: string | null): Lang {
  if (!header) return "he";
  const parts = header
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const qualityParam = params.find((item) => item.trim().startsWith("q="));
      const quality = qualityParam ? Number(qualityParam.split("=")[1]) : 1;
      return { tag, quality: Number.isFinite(quality) ? quality : 0 };
    })
    .sort((left, right) => right.quality - left.quality);
  for (const part of parts) {
    const lang = langFromTag(part.tag);
    if (lang) return lang;
  }
  return "he";
}

export function dirOf(lang: Lang): "rtl" | "ltr" {
  return lang === "he" ? "rtl" : "ltr";
}

export function localeOf(lang: Lang): "he-IL" | "ru-RU" {
  return lang === "he" ? "he-IL" : "ru-RU";
}
