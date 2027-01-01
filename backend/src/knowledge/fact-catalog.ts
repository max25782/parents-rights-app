/**
 * Каталог фактов о семье (тот же список, что в kb-crawler: только эти ключи допустимы в критериях права).
 * Здесь же: тип, границы значений и вопрос родителю. Границы проверяет код, а не модель.
 */
export type FactType = "int" | "bool" | "text";

export interface FactSpec {
  type: FactType;
  min?: number;
  max?: number;
  /** null = родителю не задаётся (считается из других данных) */
  questionRu: string | null;
  /** Вопрос, который агент задаёт родителю. Разговор идёт на иврите. */
  questionHe: string | null;
}

export const FACTS: Record<string, FactSpec> = {
  child_age_years: { type: "int", min: 0, max: 30, questionRu: "Сколько лет ребёнку?", questionHe: "בן כמה הילד?" },
  child_age_months: { type: "int", min: 0, max: 360, questionRu: null, questionHe: null },
  child_age_days: { type: "int", min: 0, max: 11000, questionRu: null, questionHe: null },
  diagnosis: { type: "text", questionRu: "Какой диагноз вам указали? Например: СДВГ, аутизм, задержка развития.", questionHe: "איזו אבחנה קיבלתם? למשל: הפרעת קשב, אוטיזם, עיכוב התפתחותי." },
  disability_percent: { type: "int", min: 0, max: 100, questionRu: "Какой процент инвалидности установлен? Если не устанавливали, напишите «нет».", questionHe: "איזה אחוז נכות נקבע? אם לא נקבע, כתבו «לא»." },
  needs_constant_supervision: { type: "bool", questionRu: "Нужен ли ребёнку постоянный присмотр взрослого?", questionHe: "האם הילד זקוק להשגחה קבועה של מבוגר?" },
  household_income_monthly: { type: "int", min: 0, max: 1_000_000, questionRu: "Каков общий доход семьи в месяц в шекелях? Примерно, до вычета налогов.", questionHe: "מה ההכנסה החודשית של המשפחה בשקלים? בערך, לפני מס." },
  parents_count: { type: "int", min: 1, max: 4, questionRu: "Сколько взрослых в семье воспитывает ребёнка: один родитель или двое?", questionHe: "כמה מבוגרים מגדלים את הילד: הורה אחד או שניים?" },
  is_single_parent: { type: "bool", questionRu: "Вы воспитываете ребёнка один (одна)?", questionHe: "אתם מגדלים את הילד לבד?" },
  children_count: { type: "int", min: 1, max: 30, questionRu: "Сколько всего детей в семье?", questionHe: "כמה ילדים יש במשפחה?" },
  residence: { type: "text", questionRu: "В каком городе вы живёте?", questionHe: "באיזו עיר אתם גרים?" },
  studies_in_special_education: { type: "bool", questionRu: "Ребёнок учится в специальном образовании (специальный класс или школа)?", questionHe: "הילד לומד בחינוך מיוחד (כיתה או בית ספר לחינוך מיוחד)?" },
  receives_disabled_child_allowance: { type: "bool", questionRu: "Ребёнок уже получает от Битуах Леуми пособие для ребёнка-инвалида (קצבת ילד נכה)?", questionHe: "האם הילד מקבל כבר קצבת ילד נכה מביטוח לאומי?" },
  is_employed: { type: "bool", questionRu: "Вы работаете?", questionHe: "אתם עובדים?" },
};

export const FACT_KEYS = Object.keys(FACTS);

function addDiagnosisCode(out: string[], raw: unknown) {
  if (typeof raw !== "string") return;
  const code = raw.trim().toLowerCase();
  if (code && code.length <= 60 && !out.includes(code)) out.push(code);
}

/** Коды диагнозов из профиля: сначала одиночный diagnosis, затем список. Пустые значения не выдумываются. */
export function diagnosisCodes(facts: Record<string, unknown> | null | undefined): string[] {
  const out: string[] = [];
  if (!facts) return out;
  if (Array.isArray(facts.diagnosis)) for (const item of facts.diagnosis) addDiagnosisCode(out, item);
  else addDiagnosisCode(out, facts.diagnosis);
  if (Array.isArray(facts.diagnoses)) for (const item of facts.diagnoses) addDiagnosisCode(out, item);
  return out;
}

export function mergeDiagnosisCodes(...groups: string[][]): string[] {
  const out: string[] = [];
  for (const group of groups) for (const code of group) addDiagnosisCode(out, code);
  return out;
}

/** Первый код остаётся в diagnosis, полный список лежит рядом. */
export function withDiagnoses(facts: Record<string, unknown>, codes: string[]): Record<string, unknown> {
  const next = { ...facts };
  const clean = mergeDiagnosisCodes(codes);
  if (!clean.length) {
    delete next.diagnosis;
    delete next.diagnoses;
    return next;
  }
  next.diagnosis = clean[0];
  next.diagnoses = clean;
  return next;
}

/** Новый диагноз добавляется к уже известным. Если нового кода нет, входящие факты не трогаем. */
export function mergeDiagnoses(existing: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
  const incomingCodes = diagnosisCodes(incoming);
  if (!incomingCodes.length) return incoming;
  return withDiagnoses(incoming, mergeDiagnosisCodes(diagnosisCodes(existing), incomingCodes));
}

/** Факты, которые можно спросить у родителя. */
export const ASKABLE = FACT_KEYS.filter((k) => FACTS[k].questionRu !== null);

/**
 * Проверка фактов, пришедших от агента: чужие ключи и значения не того типа или вне границ отбрасываются.
 * Модель не может записать в профиль семьи ничего, кроме каталога.
 */
export function sanitizeFacts(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(input ?? {})) {
    if (key === "diagnoses") continue;
    const spec = FACTS[key];
    if (!spec) continue;
    if (spec.type === "int") {
      const n = typeof raw === "string" ? Number(raw.replace(/[ ,]/g, "")) : raw;
      if (typeof n === "number" && Number.isInteger(n) && n >= (spec.min ?? 0) && n <= (spec.max ?? Infinity)) out[key] = n;
    } else if (spec.type === "bool") {
      if (typeof raw === "boolean") out[key] = raw;
    } else if (key === "diagnosis") {
      continue;
    } else if (typeof raw === "string") {
      const t = raw.trim().toLowerCase();
      if (t && t.length <= 60) out[key] = t;
    }
  }
  return withDiagnoses(out, diagnosisCodes(input ?? {}));
}
