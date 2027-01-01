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
  /** Диагноз и процент из прочитанных документов: известны для вопросов, даже пока родитель их не подтвердил. */
  questionFacts: Record<string, unknown>;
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

  const usablePercents = [...new Set(percents.map((item) => item.value))];
  const confirmedPercents = [...new Set(percents.filter((item) => item.confirmed).map((item) => item.value))];
  const conflicts = usablePercents.length > 1
    ? [{ fieldKey: "disability_percent", values: usablePercents.sort(), sourceDocumentIds: [...new Set(percents.map((item) => item.documentId))].sort() }]
    : [];

  const facts: Record<string, unknown> = {};
  const confirmedDiagnoses = [...diagnoses.values()].filter((item) => item.certainty === "confirmed").map((item) => item.code).sort();
  if (confirmedDiagnoses[0]) facts.diagnosis = confirmedDiagnoses[0];
  if (confirmedDiagnoses.length) facts.diagnoses = confirmedDiagnoses;
  if (confirmedPercents.length === 1 && usablePercents.length === 1) facts.disability_percent = Number(confirmedPercents[0]);

  const questionFacts: Record<string, unknown> = {};
  const usableDiagnoses = [...diagnoses.values()].filter((item) => item.certainty !== "excluded").map((item) => item.code).sort();
  if (usableDiagnoses[0]) questionFacts.diagnosis = usableDiagnoses[0];
  if (usableDiagnoses.length) questionFacts.diagnoses = usableDiagnoses;
  if (usablePercents.length === 1) questionFacts.disability_percent = Number(usablePercents[0]);
  if (conflicts.length) questionFacts.disability_percent_conflict = true;

  const missingCritical: string[] = [];
  if (!confirmedDiagnoses.length) missingCritical.push("diagnosis");
  if (facts.disability_percent === undefined) missingCritical.push("disability_percent");

  return {
    childId,
    diagnoses: [...diagnoses.values()].sort((a, b) => a.code.localeCompare(b.code)),
    decisions: decisions.sort((a, b) => a.sourceDocumentId.localeCompare(b.sourceDocumentId)),
    conflicts,
    facts,
    questionFacts,
    unreadableDocumentIds: unreadableDocumentIds.sort(),
    missingCritical,
  };
}

/** Одно правило для pickNext и loadProfile: usable-диагноз и usable-процент из прочитанного документа уже известны. */
export function mergeQuestionFacts(profileFacts: Record<string, unknown>, questionFacts: Record<string, unknown>, stateFacts: Record<string, unknown> = {}): Record<string, unknown> {
  const merged = { ...questionFacts, ...profileFacts, ...stateFacts };
  if (questionFacts.diagnoses && !(Array.isArray(stateFacts.diagnoses) && stateFacts.diagnoses.length) && stateFacts.diagnosis === undefined) {
    merged.diagnoses = [...new Set([...(Array.isArray(questionFacts.diagnoses) ? questionFacts.diagnoses : []), ...(Array.isArray(profileFacts.diagnoses) ? profileFacts.diagnoses : [])])];
    if (merged.diagnosis === undefined) merged.diagnosis = (merged.diagnoses as string[])[0];
  }
  if (questionFacts.disability_percent_conflict === true && stateFacts.disability_percent === undefined) {
    delete merged.disability_percent;
    merged.disability_percent_conflict = true;
  } else if (merged.disability_percent === undefined && questionFacts.disability_percent !== undefined) {
    merged.disability_percent = questionFacts.disability_percent;
  }
  return merged;
}

export function interviewNeed(profile: ChildDocumentProfile, known: Record<string, unknown>): string | null {
  const merged = mergeQuestionFacts(known, profile.questionFacts, known);
  if (profile.conflicts.some((conflict) => conflict.fieldKey === "disability_percent") && merged.disability_percent === undefined) return "disability_percent_conflict";
  if (merged.diagnosis === undefined && !(Array.isArray(merged.diagnoses) && merged.diagnoses.length)) return "diagnosis";
  if (merged.disability_percent === undefined) return "disability_percent";
  return null;
}

export function documentsStillReading(documents: { status: string }[]): boolean {
  return documents.some((doc) => doc.status === "UPLOADED" || doc.status === "PROCESSING");
}

export function medicalDocumentMissingDiagnosis(documents: ProfileDocument[]): boolean {
  const readable = documents.filter((doc) => doc.status === "NEEDS_REVIEW" || doc.status === "READY");
  const hasDiagnosis = readable.some((doc) => doc.fields.some((field) => field.fieldKey === "diagnosis" && isUsableFactValue("diagnosis", field.value) && canonicalDiagnosis(field.value)));
  if (hasDiagnosis) return false;
  return readable.some((doc) => doc.kind === "medical" && !doc.fields.some((field) => field.fieldKey === "diagnosis" && isUsableFactValue("diagnosis", field.value)));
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
