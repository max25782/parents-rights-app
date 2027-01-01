import type { Lang } from "./contracts";

/** Внутренние slug льгот (латиница через дефис в скобках) родителю не показываем. */
export const stripSlugs = (text: string): string => text.replace(/[ \t]*[(（][ \t]*[a-z0-9]+(?:-[a-z0-9]+)+[ \t]*[)）]/gi, "");

/** Язык ответа: язык последнего сообщения родителя (иврит или кириллица), иначе язык предыдущих его сообщений, иначе иврит. */
export function detectLang(text: string, history: { role: string; content: string }[] = []): Lang {
  const pick = (t: string): Lang | null => (/[\u0590-\u05FF]/.test(t) ? "he" : /[\u0400-\u04FF]/.test(t) ? "ru" : null);
  const now = pick(text);
  if (now) return now;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role !== "USER") continue;
    const l = pick(history[i].content);
    if (l) return l;
  }
  return "he";
}
