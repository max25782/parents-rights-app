import { canonicalDiagnosis, isUsableFactValue, parseDateRange } from "./extraction-validation";
import { parseDocumentDate } from "../agents/defaults/document-date";

export interface ProfileField {
  fieldKey: string;
  value: string;
  quote?: string | null;
  parentConfirmed: boolean;
}

export interface ProfileDocument {
  id: string;
  childId: string | null;
  kind: string | null;
  status: string;
  failureCode: string | null;
  fields: ProfileField[];
}

export interface AggregatedDiagnosis {
  code: string;
  certainty: "confirmed" | "suspected" | "historical" | "excluded";
  sourceDocumentIds: string[];
}

export interface AggregatedDecision {
  sourceDocumentId: string;
  percent: number | null;
  from: string | null;
  to: string | null;
  active: boolean | null;
}

export interface ChildDocumentProfile {
  childId: string;
  diagnoses: AggregatedDiagnosis[];
  decisions: AggregatedDecision[];
  conflicts: { fieldKey: string; values: string[]; sourceDocumentIds: string[] }[];
  facts: Record<string, unknown>;
  unreadableDocumentIds: string[];
  missingCritical: string[];
}

export function aggregateChildDocuments(childId: string, documents: ProfileDocument[], today = new Date()): ChildDocumentProfile {
  const own = documents
    .filter((doc) => doc.childId === childId)
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id));

  const diagnoses = new Map<string, AggregatedDiagnosis>();
  const decisions: AggregatedDecision[] = [];
  const unreadableDocumentIds: string[] = [];
  const percents: { value: string; documentId: string; confirmed: boolean }[] = [];

  for (const doc of own) {
    const unreadable = doc.status === "FAILED" || doc.failureCode === "READER_UNAVAILABLE" || doc.fields.length === 0 || doc.fields.every((field) => field.value === "unknown");
    if (unreadable) unreadableDocumentIds.push(doc.id);

    for (const field of doc.fields) {
      if (field.fieldKey === "diagnosis" && isUsableFactValue("diagnosis", field.value)) {
        const code = canonicalDiagnosis(field.value);
        if (!code) continue;
        const certainty = diagnosisCertainty(field, doc);
        const current = diagnoses.get(code);
        if (!current) diagnoses.set(code, { code, certainty, sourceDocumentIds: [doc.id] });
        else {
          if (!current.sourceDocumentIds.includes(doc.id)) current.sourceDocumentIds.push(doc.id);
          current.certainty = strongerCertainty(current.certainty, certainty);
        }
      }
      if (field.fieldKey === "disability_percent" && isUsableFactValue("disability_percent", field.value)) {
        percents.push({ value: field.value, documentId: doc.id, confirmed: field.parentConfirmed });
      }
    }

    const period = periodFrom(doc);
    const percentField = doc.fields.find((field) => field.fieldKey === "disability_percent" && isUsableFactValue("disability_percent", field.value));
    if (period || percentField) {
      const end = period?.to ?? null;
      decisions.push({
        sourceDocumentId: doc.id,
        percent: percentField ? Number(percentField.value) : null,
        from: period?.from ?? null,
        to: end,
        active: end ? dateValue(end) >= startOfDay(today) : null,
      });
    }
  }

  const confirmedPercents = percents.filter((item) => item.confirmed);
  const distinct = [...new Set(confirmedPercents.map((item) => item.value))];
  const conflicts = distinct.length > 1
    ? [{ fieldKey: "disability_percent", values: distinct.sort(), sourceDocumentIds: [...new Set(confirmedPercents.map((item) => item.documentId))].sort() }]
    : [];

  const facts: Record<string, unknown> = {};
  const confirmedDiagnoses = [...diagnoses.values()].filter((item) => item.certainty === "confirmed").map((item) => item.code).sort();
  if (confirmedDiagnoses[0]) facts.diagnosis = confirmedDiagnoses[0];
  if (confirmedDiagnoses.length) facts.diagnoses = confirmedDiagnoses;
  if (distinct.length === 1) facts.disability_percent = Number(distinct[0]);

  const missingCritical: string[] = [];
  if (!confirmedDiagnoses.length) missingCritical.push("diagnosis");
  if (facts.disability_percent === undefined) missingCritical.push("disability_percent");

  return {
    childId,
    diagnoses: [...diagnoses.values()].sort((a, b) => a.code.localeCompare(b.code)),
    decisions: decisions.sort((a, b) => a.sourceDocumentId.localeCompare(b.sourceDocumentId)),
    conflicts,
    facts,
    unreadableDocumentIds: unreadableDocumentIds.sort(),
    missingCritical,
  };
}

export function interviewNeed(profile: ChildDocumentProfile, known: Record<string, unknown>): string | null {
  if (profile.conflicts.some((conflict) => conflict.fieldKey === "disability_percent") && known.disability_percent === undefined) return "disability_percent_conflict";
  if (known.diagnosis === undefined && !(Array.isArray(known.diagnoses) && known.diagnoses.length)) return "diagnosis";
  if (known.disability_percent === undefined) return "disability_percent";
  return null;
}

function diagnosisCertainty(field: ProfileField, doc: ProfileDocument): AggregatedDiagnosis["certainty"] {
  const text = `${field.value} ${field.quote ?? ""}`;
  if (/נשלל|ruled out|исключ|לא אובחן/i.test(text)) return "excluded";
  if (/חשד|suspect|подозр/i.test(text)) return "suspected";
  if (/בעבר|histor|ранее|прошл/i.test(text)) return "historical";
  if (field.parentConfirmed) return "confirmed";
  return "suspected";
}

function strongerCertainty(a: AggregatedDiagnosis["certainty"], b: AggregatedDiagnosis["certainty"]): AggregatedDiagnosis["certainty"] {
  const rank = { confirmed: 4, suspected: 3, historical: 2, excluded: 1 };
  return rank[a] >= rank[b] ? a : b;
}

function periodFrom(doc: ProfileDocument): { from: string; to: string } | null {
  const text = doc.fields.map((field) => `${field.value} ${field.quote ?? ""}`).join(" ");
  return parseDateRange(text);
}

function dateValue(value: string): number {
  const parsed = parseDocumentDate(value);
  if (!parsed) return 0;
  const [day, month, year] = parsed.split("/").map(Number);
  return Date.UTC(year, month - 1, day);
}

function startOfDay(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}
