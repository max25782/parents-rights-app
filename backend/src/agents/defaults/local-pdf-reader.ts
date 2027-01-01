import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Injectable } from "@nestjs/common";
import { createWorker, type Worker } from "tesseract.js";
import { AgentNotConnectedError, type DocumentReaderAgent, type ReadResult } from "../contracts";
import { firstValidDate, hasInvalidDateToken, parseDocumentDate } from "./document-date";
import { diagnosesInText } from "./fact-parser";
import { normalizeDocumentText, stripEmbeddedInstructions } from "../../documents/extraction-validation";

const BINARY = path.join(process.cwd(), "bin", "ocr-pdf");
const TEXT_BIN = path.join(process.cwd(), "bin", "pdf-text");
const TESSDATA = path.join(process.cwd(), "tessdata");

/**
 * Читает PDF на этом компьютере: страницы распознаются локально, без облачной модели.
 * В профиль ребёнка ничего не пишет. Родитель подтверждает поля отдельно.
 */
@Injectable()
export class LocalPdfReader implements DocumentReaderAgent {
  async read(input: { mime: string; bytes: Buffer }): Promise<ReadResult> {
    if (input.mime !== "application/pdf") return { kind: "other", fields: [] };
    if (!(await readerReady())) throw new AgentNotConnectedError("reader");
    const text = await recognize(input.bytes);
    return { ...fieldsFromText(text), text };
  }
}

export function fieldsFromText(text: string): ReadResult {
  const clean = normalizeDocumentText(stripEmbeddedInstructions(text.replace(/\u000c/g, "\n")));
  if (!clean) return { kind: "other", fields: [], text: "" };

  const refused = /נדח|דחיית|סירוב|отказ/i.test(clean);
  const approved = /זכאות|מאושר|אושר|אישור/i.test(clean);
  const kind = /בית משפט/.test(clean) ? "other" : refused && !approved ? "refusal" : /נכות|נכה|инвалид|רפואי/i.test(clean) ? "medical" : "other";

  const fields: ReadResult["fields"] = [];
  const percent = nearestPercent(clean);
  if (percent !== undefined) {
    fields.push({ fieldKey: "disability_percent", value: String(percent), quote: windowAround(clean, `${percent}%`), ocrMatch: false });
  }
  const diagnoses = diagnosesInText(clean);
  if (!diagnoses.length && /F41\.9|חרדה/.test(clean)) diagnoses.push("anxiety");
  for (const diagnosis of diagnoses) {
    fields.push({ fieldKey: "diagnosis", value: diagnosis, quote: windowAround(clean, diagnosis) ?? windowAround(clean, "חרדה") ?? diagnosis, ocrMatch: false });
  }
  if (refused && !approved) fields.push({ fieldKey: "decision", value: "rejected", ocrMatch: false });
  const quote = hebrewSnippet(clean);
  const explanation = explainLetter(clean);
  const reviewStart = clean.match(/ב-\s*(\d{2}\/\d{2}\/\d{4})\s*יזם/)?.[1];
  const datedInExplanation = explanation !== undefined && (/С \d{2}\/\d{2}\/\d{4}/.test(explanation) || /מ-\d{2}\/\d{2}\/\d{4}/.test(explanation));
  const date = firstValidDate(clean, reviewStart);
  if (date && !datedInExplanation) fields.push({ fieldKey: "decision_date", value: date, ocrMatch: false });
  else if (!datedInExplanation && hasInvalidDateToken(clean)) {
    const raw = [...clean.matchAll(/(\d{1,2}[./]\d{1,2}[./]\d{2,4})/g)].map((match) => match[1]).find((value) => value !== reviewStart) ?? "unrecognized";
    fields.push({ fieldKey: "decision_date", value: "unknown", quote: raw, ocrMatch: false });
  }
  if (explanation || quote) fields.push({ fieldKey: "benefit", value: explanation ?? "letter", quote, ocrMatch: false });
  return { kind, fields, text: clean };
}

/** Коротко на иврите, что это за бумага. Номер удостоверения сюда не копируем. */
export function explainLetter(text: string): string | undefined {
  if (/בית משפט/.test(text)) {
    const level = /השלום/.test(text) ? "בית משפט השלום" : "בית משפט";
    const city = /באר[\s-]*שבע/.test(text) ? "בבאר שבע" : /תל[\s-]*אביב/.test(text) ? "בתל אביב" : /חיפה/.test(text) ? "בחיפה" : "";
    const caseNo = text.match(/ת\.?\s*א\.?\s*\d{2,6}-\d{2}-\d{2,4}/)?.[0]?.replace(/\s+/g, " ");
    const who = [/שופט/.test(text) ? "שופט" : "", /התובע|התובעת/.test(text) ? "תובע" : ""].filter(Boolean).join(" ו");
    return [
      `זה לא אישור לקצבה. זו כותרת של מסמך מ${level}${city ? ` ${city}` : ""}.`,
      caseNo ? `תיק אזרחי ${caseNo}.` : "",
      who ? `בכותרת מופיעים ${who}.` : "",
      "לא נמצא כאן אחוז נכות.",
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (/גמלת ילד נכה|ילד נכה/.test(text)) return explainChildBenefit(text);
  if (/ביטוח לאומי/.test(text)) return "זה מכתב של הביטוח הלאומי.";
  if (/רפואי/.test(text)) return "זה מסמך רפואי. מהתמונה לא ברור איזו החלטה התקבלה.";
  return undefined;
}

function explainChildBenefit(text: string): string {
  const partial = /השגחה חלקית/.test(text);
  const full = /השגחה מלאה/.test(text);
  const percent = text.match(/(\d{2,3})\s*%/)?.[1];
  const periodRaw = text.match(/מ-\s*(\d{2}\/\d{2}\/\d{4})\s*עד\s*(\d{2}\/\d{2}\/\d{4})/);
  const period = periodRaw && parseDocumentDate(periodRaw[1]) && parseDocumentDate(periodRaw[2]) ? periodRaw : null;
  const monthly = text.match(/גמלה חודשית בסכום\s*([\d,]+)/)?.[1];
  const monthlyFrom = text.match(/החל מחודש\s*(\d{2}\/\d{4})/)?.[1];
  const payDay = text.match(/מועבר ב-\s*(\d{1,2})\s*לחודש/)?.[1];
  const back = text.match(/תשלום של\s*([\d,]+)/)?.[1];
  const backPeriod = text.match(/התקופה שבין\s*(\d{2}\/\d{4})\s*[–-]\s*(\d{2}\/\d{4})/);
  const backDateRaw = text.match(/יועבר לחשבונך ב-\s*\.?(\d{2}\/\d{2}\/\d{4})/)?.[1];
  const backDate = backDateRaw && parseDocumentDate(backDateRaw) ? backDateRaw : undefined;
  const reviewRaw = text.match(/ב-\s*(\d{2}\/\d{2}\/\d{4})\s*יזם/)?.[1];
  const review = reviewRaw && parseDocumentDate(reviewRaw) ? reviewRaw : undefined;
  const letterDate = text.match(/(\d{1,2}\s+(?:ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)\s+\d{4})/)?.[1];
  const anxiety = /F41\.9|חרדה/.test(text);
  const temporary = /זמני|תום הזכאות/.test(text);
  const renewal = text.match(/מכתב מרופא\s*-\s*([^\n]+)/)?.[1]?.trim();
  const medicalDays = text.match(/תוך\s*(\d{2,3})\s*יום/)?.[1];
  const legalMonths = text.match(/תוך\s*(\d{1,2})\s*חודשים/)?.[1];
  const legalAid = text.match(/לסיוע משפטי[\s\S]{0,80}?(0\d{1,2}-\d{7})/)?.[1];
  const noExtend = /אין בהן כדי להאריך/.test(text);
  const benefitsList = /בל\s*61|רשימת ההטבות/.test(text);
  const lines = ["זו החלטה של הביטוח הלאומי על גמלת ילד נכה."];
  if (letterDate) lines.push(`המכתב מתאריך ${letterDate}.`);
  if (review) lines.push(`הבדיקה מחדש החלה ב-${review}.`);
  if (period && percent) {
    lines.push(`מ-${period[1]} עד ${period[2]} נקבעו ${percent}%${partial ? " עבור השגחה חלקית" : full ? " עבור השגחה מלאה" : ""}.`);
  } else if (percent) {
    lines.push(`מצוין ${percent}%.`);
  }
  if (temporary) lines.push("הזכאות זמנית: לקראת תום התקופה צריך להמציא מסמכים רפואיים עדכניים.");
  if (renewal) lines.push(`בוועדת ההמשך נדרש: מכתב מרופא ${renewal}.`);
  if (monthly) lines.push(`קצבה חודשית ${monthly} ₪${monthlyFrom ? `, מחודש ${monthlyFrom}` : ""}${payDay ? `, התשלום מועבר ב-${payDay} לחודש` : ""}.`);
  if (back) lines.push(`תשלום עבור התקופה ${backPeriod ? `${backPeriod[1]}–${backPeriod[2]}` : "הקודמת"}: ${back} ₪${backDate ? `, יועבר ב-${backDate}` : ""}.`);
  if (anxiety) lines.push("בפרוטוקול הוועדה האבחנה: חרדה (F41.9).");
  if (medicalDays) lines.push(`ערעור על הקביעה הרפואית: תוך ${medicalDays} יום מקבלת ההודעה, ערר מנומק לסניף.`);
  if (legalMonths) lines.push(`ערעור בשאלות חוק: לבית הדין האזורי לעבודה תוך ${legalMonths} חודשים מתאריך המכתב${legalAid ? `; סיוע משפטי ${legalAid}` : ""}.`);
  if (noExtend) lines.push("פנייה חוזרת לביטוח הלאומי או לסיוע המשפטי לא מאריכה את המועד להגשת ערעור.");
  if (benefitsList) lines.push("למכתב מצורפת רשימת הטבות למקבלי הקצבה (בל61).");
  return lines.join(" ");
}

function hebrewSnippet(text: string): string | undefined {
  const lines = text
    .split(/\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => [...line].filter((ch) => ch >= "\u0590" && ch <= "\u05FF").length >= 8);
  const snippet = redactIds(lines.slice(0, 3).join(" ").slice(0, 240).trim());
  return snippet || undefined;
}

function nearestPercent(text: string): number | undefined {
  const anchor = text.search(/נכות|נכה|אחוז|%/);
  const found = [...text.matchAll(/(\d{1,3})\s*(?:%|אחוז)/g)].map((match) => ({
    value: Number(match[1]),
    at: match.index ?? 0,
  }));
  const usable = found.filter((item) => item.value >= 10 && item.value <= 100);
  if (!usable.length) return undefined;
  if (anchor < 0) return usable[0].value;
  usable.sort((a, b) => Math.abs(a.at - anchor) - Math.abs(b.at - anchor));
  return usable[0].value;
}

function windowAround(text: string, needle: string): string | undefined {
  const at = text.indexOf(needle);
  if (at < 0) return undefined;
  return redactIds(text.slice(Math.max(0, at - 40), at + needle.length + 40).replace(/\s+/g, " ").trim().slice(0, 240));
}

/** Номера удостоверений в поля и цитаты не попадают: они нужны только в самом документе. */
export function redactIds(text: string): string {
  return text.replace(/(?<![\d/.,-])\d{8,9}(?![\d/.,-])/g, "•••");
}

let workerPromise: Promise<Worker> | undefined;

async function readerReady(): Promise<boolean> {
  try {
    await access(BINARY, constants.X_OK);
    await access(path.join(TESSDATA, "heb.traineddata"), constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function embeddedText(pdf: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(TEXT_BIN, [pdf], { stdio: ["ignore", "pipe", "ignore"] });
    const out: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.on("error", () => resolve(""));
    child.on("close", (code) => resolve(code === 0 ? Buffer.concat(out).toString("utf8") : ""));
  });
}

function ocrWorker(): Promise<Worker> {
  workerPromise ??= createWorker("heb", 1, { langPath: TESSDATA, gzip: false, cachePath: path.join(TESSDATA, "cache") });
  return workerPromise;
}

async function recognize(bytes: Buffer): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "ocr-"));
  const pdf = path.join(dir, `${randomUUID()}.pdf`);
  const pages = path.join(dir, "pages");
  await writeFile(pdf, bytes);
  try {
    const embedded = await embeddedText(pdf);
    if ([...embedded].filter((ch) => /\p{L}/u.test(ch)).length > 200) return embedded;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(BINARY, [pdf, pages], { stdio: ["ignore", "ignore", "pipe"] });
      const err: Buffer[] = [];
      child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
      child.on("error", () => reject(new AgentNotConnectedError("reader")));
      child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(Buffer.concat(err).toString("utf8").slice(0, 200) || "render-failed"))));
    });
    const images = (await readdir(pages)).filter((name) => name.endsWith(".png")).sort();
    const worker = await ocrWorker();
    const parts: string[] = [];
    for (const image of images) {
      const result = await worker.recognize(path.join(pages, image), {}, { text: true });
      parts.push(result.data.text);
    }
    return parts.join("\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
