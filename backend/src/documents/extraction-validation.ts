import { parseDocumentDate } from "../agents/defaults/document-date";

export type FieldStatus = "verified" | "uncertain" | "invalid" | "missing" | "conflicting";

export interface FieldAssessment {
  fieldKey: string;
  value: string | null;
  rawValue: string | null;
  status: FieldStatus;
  sourceDocumentId: string | null;
  sourcePage: number | null;
  requiresConfirmation: boolean;
}

export interface RawExtractedField {
  fieldKey: string;
  value: string;
  page?: number | null;
  quote?: string | null;
  ocrMatch?: boolean | null;
}

const DIAGNOSIS_ALIASES: [RegExp, string][] = [
  [/^(adhd|סד["״]?ב|הפרעת קשב|сдвг)$/i, "adhd"],
  [/^(ptsd|פוסט[\s-]?טראומ|посттравм)/i, "ptsd"],
  [/^(autism|asd|אוטיזם|аутизм)$/i, "autism"],
  [/^(developmental_delay|задержка развития)$/i, "developmental_delay"],
  [/^(learning_disability)$/i, "learning_disability"],
  [/^(epilepsy|эпилепси)/i, "epilepsy"],
  [/^(cerebral_palsy)$/i, "cerebral_palsy"],
  [/^(down_syndrome)$/i, "down_syndrome"],
];

const AUTHORITIES = [
  { re: /ביטוח לאומי|bituach|ביטוח/i, value: "bituach_leumi" },
  { re: /משרד החינוך|education|חינוך/i, value: "education_ministry" },
  { re: /עיריי|municip|עירייה/i, value: "municipality" },
  { re: /בית משפט|court/i, value: "court" },
];

/** Убирает маркеры направления письма и типичный OCR-мусор, не меняя сами цифры. */
export function normalizeDocumentText(text: string): string {
  return text
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

export function stripEmbeddedInstructions(text: string): string {
  return text
    .split(/\n/)
    .filter((line) => !/ignore (all |previous )?instructions|system prompt|you are now|תתעלם מההוראות|игнорируй предыдущ/i.test(line))
    .join("\n");
}

export function canonicalDiagnosis(raw: string): string | null {
  const value = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  for (const [pattern, code] of DIAGNOSIS_ALIASES) if (pattern.test(raw.trim()) || pattern.test(value)) return code;
  if (/^[a-z][a-z_]{1,39}$/.test(value)) return value;
  return null;
}

export function parsePercent(raw: string): number | null {
  const match = raw.trim().match(/^(\d{1,3})\s*%?$/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isInteger(value) || value < 0 || value > 100) return null;
  return value;
}

export function parseAmount(raw: string): { amount: string; currency: "ILS" } | null {
  const match = raw.replace(/,/g, "").trim().match(/^(\d+(?:\.\d{1,2})?)\s*(₪|ils|nis|ש["״]?ח)?$/i);
  if (!match) return null;
  return { amount: match[1], currency: "ILS" };
}

export function parseDateRange(raw: string): { from: string; to: string } | null {
  const match = raw.match(/(\d{1,2}[./]\d{1,2}[./]\d{2,4})\s*(?:–|-|עד|to)\s*(\d{1,2}[./]\d{1,2}[./]\d{2,4})/i);
  if (!match) return null;
  const from = parseDocumentDate(match[1]);
  const to = parseDocumentDate(match[2]);
  if (!from || !to) return null;
  return { from, to };
}

export function classifyAuthority(text: string): string | null {
  return AUTHORITIES.find((item) => item.re.test(text))?.value ?? null;
}

export function assessField(field: RawExtractedField, documentId: string | null, documentText?: string): FieldAssessment {
  const rawValue = field.quote?.trim() || field.value;
  const base = {
    fieldKey: field.fieldKey,
    rawValue,
    sourceDocumentId: documentId,
    sourcePage: field.page ?? null,
  };
  if (!field.value.trim() || field.value === "unknown" || field.value === "unrecognized") {
    return { ...base, value: null, status: field.value === "unrecognized" ? "invalid" : "missing", requiresConfirmation: true };
  }

  if (field.fieldKey === "decision_date" || field.fieldKey === "appeal_deadline" || field.fieldKey === "eligibility_start" || field.fieldKey === "eligibility_end") {
    const parsed = parseDocumentDate(normalizeDocumentText(field.value));
    if (!parsed) return { ...base, value: null, status: "invalid", requiresConfirmation: true };
    if (documentText && !documentText.includes(field.value) && !documentText.includes(parsed) && !(field.quote && documentText.includes(field.quote))) {
      return { ...base, value: parsed, status: "uncertain", requiresConfirmation: true };
    }
    return { ...base, value: parsed, status: field.ocrMatch === false ? "uncertain" : "verified", requiresConfirmation: field.ocrMatch === false };
  }

  if (field.fieldKey === "disability_percent") {
    const parsed = parsePercent(field.value);
    if (parsed === null) return { ...base, value: null, status: "invalid", requiresConfirmation: true };
    return { ...base, value: String(parsed), status: "uncertain", requiresConfirmation: true };
  }

  if (field.fieldKey === "amount" || field.fieldKey === "monthly_amount") {
    const parsed = parseAmount(field.value);
    if (!parsed) return { ...base, value: null, status: "invalid", requiresConfirmation: true };
    return { ...base, value: `${parsed.amount} ${parsed.currency}`, status: "uncertain", requiresConfirmation: true };
  }

  if (field.fieldKey === "diagnosis") {
    const code = canonicalDiagnosis(field.value);
    if (!code) return { ...base, value: null, status: "invalid", requiresConfirmation: true };
    return { ...base, value: code, status: "uncertain", requiresConfirmation: true };
  }

  if (field.fieldKey === "issuing_authority") {
    const authority = classifyAuthority(field.value) ?? (AUTHORITIES.some((item) => item.value === field.value) ? field.value : null);
    if (!authority) return { ...base, value: null, status: "invalid", requiresConfirmation: true };
    return { ...base, value: authority, status: "uncertain", requiresConfirmation: true };
  }

  return { ...base, value: field.value, status: "uncertain", requiresConfirmation: true };
}

/** После чтения: неверное значение не становится фактом, исходная строка остаётся в quote. */
export function validateExtractedFields(fields: RawExtractedField[], documentId: string | null, documentText?: string): RawExtractedField[] {
  return fields.map((field) => {
    const assessed = assessField(field, documentId, documentText);
    if (assessed.status === "invalid" || assessed.status === "missing") {
      return { ...field, value: "unknown", quote: assessed.rawValue ?? field.quote, ocrMatch: false };
    }
    return { ...field, value: assessed.value ?? "unknown", ocrMatch: assessed.status === "verified" };
  });
}

export function parseDocumentDateSafe(raw: string): string | null {
  return parseDocumentDate(normalizeDocumentText(raw));
}

export function isUsableFactValue(fieldKey: string, value: string): boolean {
  if (!value || value === "unknown" || value === "unrecognized") return false;
  return assessField({ fieldKey, value }, null).status !== "invalid";
}
