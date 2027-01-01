import { FACTS } from "../../knowledge/fact-catalog";

const CITIES: [RegExp, string][] = [
  [/хайф|חיפה|haifa/i, "haifa"],
  [/тель[\s-]?авив|תל[\s-]?אביב|tel[\s-]?aviv/i, "tel-aviv"],
  [/бе[эе]р[\s-]?шев|באר[\s-]?שבע|beer[\s-]?sheva/i, "beer-sheva"],
  [/к[аэ]рн[еэ]й[\s-]?шомрон|קרני[\s-]?שומרון|karnei/i, "karnei-shomron"],
];

const DIAGNOSES: [RegExp, string][] = [
  [/сдвг|дефицит[а-я]* внимани|adhd|ADHD|הפרעת קשב|קשב וריכוז/i, "adhd"],
  [/аутизм|аутист|(?<![а-яёa-z0-9])рас(?![а-яёa-z0-9])|asd|אוטיזם|אוטיסט/i, "autism"],
  [/задержк[аи]? (психо|речев|развит)|ЗПР|ЗРР/i, "developmental_delay"],
  [/дислекси|дисграфи|нарушени[ея] чтения/i, "learning_disability"],
  [/эпилепси/i, "epilepsy"],
  [/(?<![а-яёa-z0-9])цп(?![а-яёa-z0-9])|церебральн/i, "cerebral_palsy"],
  [/синдром дауна|down/i, "down_syndrome"],
  [/ptsd|посттравм|פוסט[\s-]?טראומ/i, "ptsd"],
];

export function diagnosesInText(text: string): string[] {
  const found: string[] = [];
  for (const [pattern, code] of DIAGNOSES) if (pattern.test(text) && !found.includes(code)) found.push(code);
  return found;
}

const YES = /^(да|ага|конечно|угу|yes|верно|именно|так и есть|нужен|нужна|нужно|работаю|учится)(?![а-яёa-z0-9])|^(כן|בטח|נכון|ברור|אכן|יש|צריך|עובד|עובדת|לומד|לומדת)(?![א-ת])/i;
const NO = /^(нет(?![а-яёa-z0-9])|no(?![а-яёa-z0-9])|не нужен|не нужна|не работаю|не учится|нету)|^(לא|אין)(?![א-ת])/i;

/**
 * Разбор свободного текста родителя без модели: числа, города, диагнозы, да/нет на заданный вопрос.
 * Запасной интервьюер на этом и работает; LLM-интервьюер потом заменяет только эту функцию.
 */
export function extractFactsRules(text: string, expecting: string[]): { facts: Record<string, unknown>; skipped: string[] } {
  const t = text.trim();
  const facts: Record<string, unknown> = {};
  const skipped: string[] = [];
  const first = expecting[0];

  if (/^(не знаю|не уверен|не уверена|пропустить|не помню|затрудняюсь|לא יודע|לא יודעת|לא זוכר|לא זוכרת|אין לי מושג)/i.test(t)) {
    if (first) skipped.push(first);
    return { facts, skipped };
  }

  const years = t.match(/(\d{1,2})\s*(?:лет|года|год)(?![а-яёa-z0-9])/i);
  const months = t.match(/(\d{1,3})\s*(?:мес|месяц)/i);
  if (years) facts.child_age_years = Number(years[1]);
  else if (months) {
    facts.child_age_months = Number(months[1]);
    facts.child_age_years = Math.floor(Number(months[1]) / 12);
  }

  for (const [re, code] of DIAGNOSES) if (re.test(t)) (facts.diagnosis = code);
  for (const [re, code] of CITIES) if (re.test(t)) facts.residence = code;
  const specialEducation = readSpecialEducation(t);
  if (specialEducation !== undefined) facts.studies_in_special_education = specialEducation;
  if (/одинок(ая|ий) (мать|мама|отец|папа|родитель)|воспитываю (один|одна|его один|её одна)|без отца|без мужа|единственный родитель/i.test(t)) facts.is_single_parent = true;
  const pct = t.match(/(\d{1,3})\s*%\s*(?:инвалид|нетот)?/i) ?? t.match(/(?:נכות|инвалидность)\D{0,12}(\d{1,3})/i);
  if (pct && (first === "disability_percent" || /инвалид|נכות/i.test(t))) facts.disability_percent = Number(pct[1]);

  // ответ на заданный вопрос
  if (first && !(first in facts)) {
    const spec = FACTS[first];
    if (spec?.type === "bool") {
      if (!(first in facts) && YES.test(t)) facts[first] = true;
      else if (!(first in facts) && NO.test(t)) facts[first] = false;
    } else if (spec?.type === "int") {
      const n = t.match(/\d[\d ,]*/);
      if (n) facts[first] = Number(n[0].replace(/[ ,]/g, ""));
      else if (first === "disability_percent" && NO.test(t)) facts[first] = 0;
      else if (first === "parents_count" && /один|одна|одинок/i.test(t)) facts[first] = 1;
      else if (first === "parents_count" && /двое|два|оба/i.test(t)) facts[first] = 2;
    } else if (first === "residence" && t.length <= 40 && !/\d/.test(t)) {
      facts.residence = `other:${t.toLowerCase().replace(/\s+/g, "-").slice(0, 30)}`; // города вне базы: действуют только национальные льготы
    } else if (first === "diagnosis" && t.length <= 40 && !/\d/.test(t) && !("diagnosis" in facts)) {
      facts.diagnosis = "other";
    }
  }
  return { facts, skipped };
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
