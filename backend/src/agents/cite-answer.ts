const CHECK_HE = "כדאי לבדוק את הפרטים בביטוח הלאומי.";
const CHECK_RU = "Проверьте у Битуах Леуми.";
const LETTER_HE = "לפי המכתב שלכם";
const LETTER_RU = "по вашему письму";

const FIGURE = /\d+(?:[.,]\d+)?\s*(?:%|₪|ש["״]ח|руб)?|\d+\s*(?:יום|ימים|חודש|חודשים|дней|дня|месяц)|נקודות?\s*זיכוי/i;
const SOURCE = /https?:\/\/[^\s]+/i;
const FROM_LETTER = /לפי המכתב|לפי המסמך|по вашему письму|по письму|в вашем письме|במכתב שלכם/i;

export interface CiteInput {
  text: string;
  lang: "he" | "ru";
  /** ссылки из найденных фрагментов базы знаний */
  sourceUrls: string[];
  /** числа и даты, которые есть в загруженном письме */
  letterFigures: string[];
}

/**
 * Сумма, процент, срок и право остаются в ответе только со ссылкой на источник из базы
 * или с пометкой, что цифра взята из письма родителя. Иначе цифру не называем.
 */
export function citeAnswer(input: CiteInput): string {
  const urls = [...new Set(input.sourceUrls.filter((url) => /^https?:\/\//.test(url)))];
  const kept: string[] = [];
  let dropped = false;
  for (const sentence of splitSentences(input.text)) {
    if (!FIGURE.test(sentence) && !/נקודות?\s*זיכוי/.test(sentence)) {
      kept.push(sentence);
      continue;
    }
    const fromLetter = input.letterFigures.some((figure) => figure && sentence.includes(figure));
    if (fromLetter) {
      kept.push(FROM_LETTER.test(sentence) ? sentence : `${input.lang === "ru" ? LETTER_RU : LETTER_HE}: ${sentence}`);
      continue;
    }
    if (urls.length && (SOURCE.test(sentence) || urls.some((url) => sentence.includes(url)))) {
      kept.push(sentence);
      continue;
    }
    if (urls.length) {
      kept.push(`${sentence} ${urls[0]}`);
      continue;
    }
    dropped = true;
  }
  const body = kept.join(" ").replace(/\s+/g, " ").trim();
  if (!dropped) return body || input.text;
  const check = input.lang === "ru" ? CHECK_RU : CHECK_HE;
  return body ? `${body} ${check}` : check;
}

/** Запасной разбор документа: только поля письма, без свободного текста модели. */
export function letterFieldsOnly(fields: { fieldKey: string; value: string; quote?: string | null }[], lang: "he" | "ru"): string | null {
  const lines = fields
    .filter((field) => field.value && field.value !== "unknown" && field.value !== "unrecognized" && field.value !== "letter")
    .map((field) => `${field.fieldKey}: ${field.value}`);
  if (!lines.length) return null;
  const cited = citeAnswer({ text: lines.join(". "), lang, sourceUrls: [], letterFigures: letterFigures(fields) });
  const check = lang === "ru" ? CHECK_RU : CHECK_HE;
  return cited.includes(check) ? cited : `${cited} ${check}`;
}

export function letterFigures(fields: { value: string; quote?: string | null }[]): string[] {
  const text = fields.flatMap((field) => [field.value, field.quote ?? ""]).join(" ");
  return [...text.matchAll(/\d+(?:[.,]\d+)?%?|\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{1,2}\/\d{4}/g)].map((match) => match[0]);
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
}
