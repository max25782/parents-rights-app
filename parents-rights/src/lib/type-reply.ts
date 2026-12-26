const WORD_MS = 30;
const MAX_REPLY_MS = 4000;

function isSpace(char: string): boolean {
  return char !== "" && /\s/u.test(char);
}

/**
 * Точные префиксы исходной строки по границам слов.
 * Каждый префикс — это slice, поэтому пробелы, переводы строк и знаки не меняются,
 * а финальный префикс побайтно равен тексту сервера.
 * Посимвольно нельзя: для иврита и русского это ломает bidi.
 */
export function wordPrefixes(text: string): string[] {
  if (text.length === 0) return [];
  const prefixes: string[] = [];
  let index = 0;
  while (index < text.length) {
    while (index < text.length && isSpace(text.charAt(index))) index += 1;
    if (index >= text.length) break;
    while (index < text.length && !isSpace(text.charAt(index))) index += 1;
    while (index < text.length && isSpace(text.charAt(index))) index += 1;
    prefixes.push(text.slice(0, index));
  }
  const last = prefixes[prefixes.length - 1];
  if (last !== text) prefixes.push(text);
  return prefixes;
}

/** 25–35 мс на слово, но весь ответ не дольше ~4 секунд. Первое слово показывается сразу. */
export function wordDelayMs(steps: number): number {
  if (steps <= 1) return WORD_MS;
  return Math.min(WORD_MS, MAX_REPLY_MS / (steps - 1));
}
