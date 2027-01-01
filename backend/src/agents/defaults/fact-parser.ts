import { FACTS, withDiagnoses } from "../../knowledge/fact-catalog";
import { isSettlementWord, lookupSettlement } from "./settlements";

const DIAGNOSES: [RegExp, string][] = [
  [/сдвг|дефицит[а-я]* внимани|adhd|ADHD|הפרעת קשב|קשב וריכוז/i, "adhd"],
  [/аутизм|аутист|(?<![а-яёa-z0-9])рас(?![а-яёa-z0-9])|asd|אוטיזם|אוטיסט/i, "autism"],
  [/задержк[аи]? (психо|речев|развит)|ЗПР|ЗРР/i, "developmental_delay"],
  [/дислекси|дисграфи|нарушени[ея] чтения/i, "learning_disability"],
  [/эпилепси|אפילפסיה/i, "epilepsy"],
  [/(?<![а-яёa-z0-9])цп(?![а-яёa-z0-9])|церебральн|שיתוק מוחין/i, "cerebral_palsy"],
  [/синдром дауна|down|תסמונת דאון/i, "down_syndrome"],
  [/тревожн|חרדה|anxiety/i, "anxiety"],
  [/ptsd|посттравм|פוסט[\s-]?טראומ/i, "ptsd"],
];

export function diagnosesInText(text: string): string[] {
  const found: string[] = [];
  for (const [pattern, code] of DIAGNOSES) if (pattern.test(text) && !found.includes(code)) found.push(code);
  return found;
}

const YES = /^(да|ага|конечно|угу|yes|верно|именно|так и есть|нужен|нужна|нужно|работаю|учится)(?![а-яёa-z0-9])|^(כן|בטח|נכון|ברור|אכן|יש|צריך|עובד|עובדת|לומד|לומדת)(?![א-ת])/i;
const NO = /^(нет(?![а-яёa-z0-9])|no(?![а-яёa-z0-9])|не нужен|не нужна|не работаю|не учится|нету)|^(לא|אין)(?![א-ת])/i;

/** Имя только из фразы про ребёнка. Город и любое другое слово именем не становятся. */
const CHILD_NAME =
  /(?:^|[^\p{L}])(?:הבת|הבן|בת|בן)\s+שלי\s+([\p{L}][\p{L}'׳-]{1,30})|(?:^|[^\p{L}])(?:дочь|сын)\s+(?:моя|мой|мою)?\s*([\p{L}][\p{L}'-]{1,30})/iu;

export interface ExtractedTurn {
  facts: Record<string, unknown>;
  skipped: string[];
  childName?: string;
}

/**
 * Разбор свободного текста родителя без модели: числа, диагнозы, да/нет на заданный вопрос.
 * Город берётся только когда мы спросили город, и только если название есть в справочнике.
 */
export function extractFactsRules(text: string, expecting: string[]): ExtractedTurn {
  const t = text.trim();
  const facts: Record<string, unknown> = {};
  const skipped: string[] = [];
  const first = expecting[0];

  if (/^(не знаю|не уверен|не уверена|пропустить|не помню|затрудняюсь|לא יודע|לא יודעת|לא זוכר|לא זוכרת|אין לי מושג)/i.test(t)) {
    if (first) skipped.push(first);
    return { facts, skipped };
  }

  const childName = readChildName(t);
  const years = t.match(/(\d{1,2})\s*(?:лет|года|год)(?![а-яёa-z0-9])/i) ?? t.match(/(?:בת|בן)\s+(\d{1,2})(?!\d)/) ?? t.match(/(\d{1,2})\s*(?:שנים|שנה)(?![א-ת])/);
  const months = t.match(/(\d{1,3})\s*(?:мес|месяц)/i);
  if (years) facts.child_age_years = Number(years[1]);
  else if (months) {
    facts.child_age_months = Number(months[1]);
    facts.child_age_years = Math.floor(Number(months[1]) / 12);
  }

  const diagnoses = DIAGNOSES.filter(([re]) => re.test(t)).map(([, code]) => code);
  if (diagnoses.length) Object.assign(facts, withDiagnoses(facts, diagnoses));
  const specialEducation = readSpecialEducation(t);
  if (specialEducation !== undefined) facts.studies_in_special_education = specialEducation;
  if (/одинок(ая|ий) (мать|мама|отец|папа|родитель)|воспитываю (один|одна|его один|её одна)|без отца|без мужа|единственный родитель/i.test(t)) facts.is_single_parent = true;
  const pct = t.match(/(\d{1,3})\s*%\s*(?:инвалид|נכות)?/i) ?? t.match(/(?:נכות|инвалидность)\D{0,12}(\d{1,3})/i) ?? t.match(/(\d{1,3})\s*%\s*נכות/);
  if (pct && (first === "disability_percent" || /инвалид|נכות|%/i.test(t))) facts.disability_percent = Number(pct[1]);

  if (first === "residence") {
    const place = lookupSettlement(t);
    if (place) facts.residence = place.slug;
  }

  // ответ на заданный вопрос
  if (first && !(first in facts)) {
    const spec = FACTS[first];
    if (spec?.type === "bool") {
      if (YES.test(t)) facts[first] = true;
      else if (NO.test(t)) facts[first] = false;
    } else if (spec?.type === "int") {
      const n = t.match(/\d[\d ,]*/);
      if (n) facts[first] = Number(n[0].replace(/[ ,]/g, ""));
      else if (first === "disability_percent" && NO.test(t)) facts[first] = 0;
      else if (first === "parents_count" && /один|одна|одинок/i.test(t)) facts[first] = 1;
      else if (first === "parents_count" && /двое|два|оба/i.test(t)) facts[first] = 2;
    } else if (first === "diagnosis" && t.length <= 40 && !/\d/.test(t) && !("diagnosis" in facts) && !isSettlementWord(t) && !childName) {
      facts.diagnosis = "other";
    }
  }
  return childName ? { facts, skipped, childName } : { facts, skipped };
}

export function readChildName(text: string): string | undefined {
  const match = text.match(CHILD_NAME);
  const raw = (match?.[1] ?? match?.[2] ?? "").trim();
  if (!raw || isSettlementWord(raw) || /^\d+$/.test(raw)) return undefined;
  if (/^(שלי|הילד|הילדה|בת|בן)$/i.test(raw)) return undefined;
  return raw;
}

/** «כיתה רגילה» — обычный класс, не специальное образование. «רגיל» одно слово тоже, его не путаем с «מיוחד». */
function readSpecialEducation(text: string): boolean | undefined {
  const special = /חינוך מיוחד|כיתה מיוחדת|בית ספר מיוחד|כיתת תקשורת|(?<![\p{L}])מיוחד(?![\p{L}])|специальн\p{L}*\s+(класс|школ|образован)/iu.test(text);
  const regular = /כיתה רגילה|חינוך רגיל|בית ספר רגיל|(?<![\p{L}])רגילה?(?![\p{L}])|обычн\p{L}*\s+(класс|школ)/iu.test(text);
  if (NO.test(text) && special) return false;
  if (special) return true;
  if (regular) return false;
  return undefined;
}
