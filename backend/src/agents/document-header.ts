import { parseDocumentDate } from "./defaults/document-date";
import { settlementBySlug } from "./defaults/settlements";

export interface DocumentHeaderInput {
  lang: "he" | "ru";
  kind: string | null;
  childName: string | null;
  fields: { fieldKey: string; value: string }[];
}

/** Первая строка ответа по документу: что это за бумага, на чьё имя и за какой период. */
export function documentHeader(input: DocumentHeaderInput): string {
  const benefit = input.fields.find((field) => field.fieldKey === "benefit")?.value ?? "";
  const period = periodOf(benefit, input.fields);
  const name = input.childName?.trim() || null;
  if (input.lang === "ru") {
    const type = typeRu(input.kind, benefit);
    const who = name ? ` на имя ${name}` : "";
    const when = period ? `, период ${period}` : "";
    return `${type}${who}${when}.`;
  }
  const type = typeHe(input.kind, benefit);
  const who = name ? ` על שם ${name}` : "";
  const when = period ? `, לתקופה ${period}` : "";
  return `${type}${who}${when}.`;
}

function typeHe(kind: string | null, benefit: string): string {
  if (/גמלת ילד נכה|ילד נכה/.test(benefit)) return "זה מכתב על גמלת ילד נכה";
  if (kind === "refusal") return "זה מכתב סירוב";
  if (kind === "medical") return "זה מסמך רפואי";
  return "זה המסמך שהעליתם";
}

function typeRu(kind: string | null, benefit: string): string {
  if (/גמלת ילד נכה|ילד נכה/.test(benefit)) return "Это письмо о пособии на ребёнка с инвалидностью";
  if (kind === "refusal") return "Это письмо об отказе";
  if (kind === "medical") return "Это медицинский документ";
  return "Это загруженный документ";
}

function periodOf(benefit: string, fields: { fieldKey: string; value: string }[]): string | null {
  const range = benefit.match(/מ-?\s*(\d{1,2}[./]\d{1,2}[./]\d{2,4})\s*עד\s*(\d{1,2}[./]\d{1,2}[./]\d{2,4})/);
  if (range) {
    const from = parseDocumentDate(range[1]);
    const to = parseDocumentDate(range[2]);
    if (from && to) return `${from}–${to}`;
  }
  const date = fields.find((field) => field.fieldKey === "decision_date")?.value;
  return date ? parseDocumentDate(date) : null;
}

export function cityLabel(slug: string | undefined, lang: "he" | "ru"): string | null {
  if (!slug) return null;
  const place = settlementBySlug(slug);
  if (!place) return null;
  return lang === "he" ? place.he : place.slug;
}
