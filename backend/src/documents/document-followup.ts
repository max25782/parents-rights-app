import type { BenefitAssessment } from "../knowledge/knowledge.service";
import { citeAnswer, letterFigures } from "../agents/cite-answer";
import { parseDocumentDate } from "../agents/defaults/document-date";

export type FollowupLang = "he" | "ru";

export interface FollowupField {
  fieldKey: string;
  value: string;
  quote?: string | null;
}

export interface FollowupDocument {
  id: string;
  kind: string | null;
  status: string;
  failureCode: string | null;
  fields: FollowupField[];
}

export interface FollowupInput {
  lang: FollowupLang;
  childName: string;
  documents: FollowupDocument[];
  benefits: BenefitAssessment[];
}

const BTL = "https://www.btl.gov.il";
const KOL = "https://www.kolzchut.org.il";

export function documentSignature(doc: FollowupDocument): string {
  const fields = [...doc.fields]
    .map((field) => `${field.fieldKey}=${field.value}`)
    .sort()
    .join("|");
  return `${doc.id}|${doc.kind ?? ""}|${doc.failureCode ?? ""}|${fields}`;
}

export function batchKey(documents: FollowupDocument[]): string {
  return [...new Set(documents.map(documentSignature))].sort().join(";");
}

export function composeFollowup(input: FollowupInput): string {
  const he = input.lang === "he";
  const lines: string[] = [];
  const clear: FollowupDocument[] = [];
  let unclear = false;

  for (const doc of input.documents) {
    const summary = describeDocument(doc, input.childName, he);
    lines.push(summary.line);
    if (summary.unclear) unclear = true;
    else clear.push(doc);
  }

  const letter = letterFacts(clear, he);
  if (letter.length) lines.push("", ...letter);

  const rights = rightsLines(input.benefits, he);
  if (rights.length) lines.push("", ...rights);

  lines.push("");
  if (unclear) {
    lines.push(
      he
        ? "חלק מהמסמכים לא נקראו עד הסוף. לא הסקתי מהם מסקנות. צלמו שוב: חד יותר, את כל הדף, בלי השתקפות."
        : "Часть документов не удалось прочитать до конца. Выводов по ним нет. Сфотографируйте снова: чётче, целиком, без бликов.",
    );
  }
  lines.push(he ? "יש עוד מסמכים?" : "Есть ещё документы?");
  const figures = letterFigures(input.documents.flatMap((doc) => doc.fields));
  const sourceUrls = input.benefits.flatMap((benefit) => benefit.sources.map((source) => source.url));
  return lines
    .map((line) => (line.trim() ? citeAnswer({ text: line, lang: input.lang, sourceUrls, letterFigures: figures }) : line))
    .join("\n");
}

function describeDocument(doc: FollowupDocument, childName: string, he: boolean): { line: string; unclear: boolean } {
  const text = doc.fields.map((field) => `${field.value} ${field.quote ?? ""}`).join(" ");
  const type = documentType(doc, text, he);
  const dateField = doc.fields.find((field) => field.fieldKey === "decision_date");
  const validDate = dateField ? parseDocumentDate(dateField.value) : null;
  const period = periodOf(text);
  const unread =
    doc.status === "FAILED" ||
    doc.failureCode === "READER_UNAVAILABLE" ||
    doc.fields.length === 0 ||
    /לא ברור|не удалось|לא הצלחתי/.test(text) ||
    dateField?.value === "unrecognized" ||
    (dateField !== undefined && validDate === null);

  const when = period ?? validDate ?? (he ? "תאריך לא זוהה" : "дата не распознана");
  const line = `${type}, ${childName}, ${when}`;
  if (unread) {
    const note = he ? "לא הצלחתי לקרוא את המסמך עד הסוף." : "Не удалось прочитать документ до конца.";
    return { line: `${line}. ${note}`, unclear: true };
  }
  return { line, unclear: false };
}

function documentType(doc: FollowupDocument, text: string, he: boolean): string {
  if (/ביטוח לאומי|גמלת ילד נכה|ילד נכה/.test(text)) return he ? "החלטת ביטוח לאומי" : "Решение Битуах Леуми";
  if (/חינוך|בית ספר|משרד החינוך/.test(text)) return he ? "מכתב מחלקת החינוך" : "Письмо отдела образования";
  if (doc.kind === "medical" || /רפואי/.test(text)) return he ? "מסמך רפואי" : "Медицинский документ";
  if (doc.kind === "refusal") return he ? "מכתב סירוב" : "Письмо об отказе";
  return he ? "מסמך" : "Документ";
}

function periodOf(text: string): string | null {
  const match = text.match(/(\d{1,2}[./]\d{1,2}[./]\d{2,4})\s*[–\-עד]+\s*(\d{1,2}[./]\d{1,2}[./]\d{2,4})/);
  if (!match) return null;
  const from = parseDocumentDate(match[1]);
  const to = parseDocumentDate(match[2]);
  if (!from || !to) return null;
  return `${from}–${to}`;
}

function letterFacts(documents: FollowupDocument[], he: boolean): string[] {
  const lines: string[] = [];
  const said = he ? "לפי המכתב שלכם" : "по вашему письму";
  for (const doc of documents) {
    const text = doc.fields.map((field) => `${field.value} ${field.quote ?? ""}`).join(" ");
    const amounts = [...new Set([...text.matchAll(/(\d[\d,]*)\s*₪/g)].map((match) => match[1]))];
    for (const amount of amounts) lines.push(`${said}: ${amount} ₪.`);
    const period = periodOf(text);
    if (period) {
      lines.push(`${said}: ${period}.`);
      lines.push(
        he
          ? `${said}: לפני סוף התקופה כדאי לאסוף מסמכים רפואיים חדשים.`
          : `${said}: до окончания срока стоит заранее собрать новые медицинские документы.`,
      );
    }
    const percent = doc.fields.find((field) => field.fieldKey === "disability_percent")?.value;
    if (percent) lines.push(`${said}: ${percent}%.`);
  }
  return lines;
}

function rightsLines(benefits: BenefitAssessment[], he: boolean): string[] {
  const likely = benefits.filter((benefit) => benefit.verdict === "likely").slice(0, 6);
  const unknown = benefits.filter((benefit) => benefit.verdict === "unknown").slice(0, 3);
  if (likely.length === 0 && unknown.length === 0) {
    return [
      he
        ? `במאגר לא מצאתי זכות עם מקור למצב הזה. בדקו בביטוח הלאומי: ${BTL} ובכל-זכות: ${KOL}.`
        : `В базе нет права с источником для этой ситуации. Проверьте у Битуах Леуми: ${BTL} и на Кол-Зхут: ${KOL}.`,
    ];
  }
  const lines = likely.length ? [he ? "לפי המאגר, עשויות להתאים:" : "По базе знаний могут подходить:"] : [he ? "לפי המאגר:" : "По базе знаний:"];
  for (const benefit of likely) {
    const name = he ? benefit.nameHe : benefit.nameRu || benefit.nameHe;
    const source = benefit.sources[0]?.url;
    if (!source) {
      lines.push(
        he
          ? `• ${name}: בדקו בביטוח הלאומי או בעירייה. ${BTL}`
          : `• ${name}: проверьте у Битуах Леуми или в муниципалитете. ${BTL}`,
      );
      continue;
    }
    const amount = amountOf(benefit);
    lines.push(amount ? `• ${name}: ${amount}. ${source}` : `• ${name}. ${source}`);
  }
  for (const benefit of unknown) {
    const name = he ? benefit.nameHe : benefit.nameRu || benefit.nameHe;
    const source = benefit.sources[0]?.url;
    if (!source) {
      lines.push(
        he
          ? `• ${name}: הסכום והמועד תלויים בפרט שעוד לא ידוע. בדקו בביטוח הלאומי.`
          : `• ${name}: сумма и срок зависят от факта, которого ещё нет. Проверьте у Битуах Леуми.`,
      );
      continue;
    }
    lines.push(
      he
        ? `• ${name}: הסכום והמועד תלויים בפרט שעוד לא ידוע. בדקו במקור: ${source}`
        : `• ${name}: сумма и срок зависят от факта, которого ещё нет. Проверьте у источника: ${source}`,
    );
  }
  return lines;
}

function amountOf(benefit: BenefitAssessment): string | null {
  if (!benefit.sources[0]?.url) return null;
  const amounts = benefit.data.amounts;
  if (!Array.isArray(amounts) || !amounts[0] || typeof amounts[0] !== "object") return null;
  const value = (amounts[0] as { value?: unknown }).value;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
