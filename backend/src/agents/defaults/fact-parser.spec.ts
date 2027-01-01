import { extractFactsRules } from "./fact-parser";

describe("extractFactsRules", () => {
  it("возраст и диагноз рядом со знаками препинания (регрессия: \\b не видит кириллицу)", () => {
    expect(extractFactsRules("Здравствуйте, ребёнку 8 лет, у него СДВГ", []).facts).toMatchObject({ child_age_years: 8, diagnosis: "adhd", diagnoses: ["adhd"] });
    expect(extractFactsRules("ему 14 лет.", []).facts.child_age_years).toBe(14);
  });
  it("несколько известных диагнозов в одном сообщении сохраняются все", () => {
    expect(extractFactsRules("у ребёнка СДВГ и аутизм", []).facts).toMatchObject({ diagnosis: "adhd", diagnoses: ["adhd", "autism"] });
  });
  it("да/нет с запятой и без", () => {
    expect(extractFactsRules("да, постоянно", ["needs_constant_supervision"]).facts.needs_constant_supervision).toBe(true);
    expect(extractFactsRules("нет, не нужен", ["is_employed"]).facts.is_employed).toBe(false);
    expect(extractFactsRules("нету", ["is_employed"]).facts.is_employed).toBe(false);
  });
  it("«не знаю» пропускает вопрос", () => {
    expect(extractFactsRules("не знаю", ["household_income_monthly"]).skipped).toEqual(["household_income_monthly"]);
  });
  it("город принимается только из справочника и только как ответ на вопрос о городе", () => {
    expect(extractFactsRules("Хайфа", ["residence"]).facts.residence).toBe("haifa");
    expect(extractFactsRules("Нетания", ["residence"]).facts.residence).toBe("netanya");
    expect(extractFactsRules("קרני שומרון", ["residence"]).facts.residence).toBe("karnei-shomron");
    expect(extractFactsRules("קרני שומרון", ["diagnosis"]).facts.residence).toBeUndefined();
    expect(extractFactsRules("Нетания", ["residence"]).facts.diagnosis).toBeUndefined();
    expect(extractFactsRules("какая-то деревня", ["residence"]).facts.residence).toBeUndefined();
  });
  it("имя ребёнка только из фразы про ребёнка, город именем не становится", () => {
    expect(extractFactsRules("בת שלי דניאלה בת 11 50% נכות", []).childName).toBe("דניאלה");
    expect(extractFactsRules("בת שלי דניאלה בת 11 50% נכות", []).facts).toMatchObject({ child_age_years: 11, disability_percent: 50 });
    expect(extractFactsRules("קרני שומרון", ["residence"]).childName).toBeUndefined();
  });
});

import { RuleRouter } from "./rule-agents";

describe("RuleRouter", () => {
  const r = new RuleRouter();
  const route = (text: string, expecting: string[] = []) => r.route({ text, step: "interview", expecting });
  it("конкретный вопрос идёт к эксперту, ответ на вопрос интервью нет", async () => {
    expect(await route("Какая сумма пособия на ребёнка-инвалида?")).toBe("rights_question");
    expect(await route("Можно ли получить скидку на арнону?")).toBe("rights_question");
    expect(await route("Ребёнку 8 лет, у него СДВГ")).toBe("interview");
    expect(await route("да", ["needs_constant_supervision"])).toBe("interview");
    expect(await route("Какая сумма пособия?", ["child_age_years"])).toBe("interview"); // пока ждём ответ на свой вопрос, всё считается ответом
  });
});

describe("процент инвалидности на иврите", () => {
  it("«50% נכות» и «נכות 50%» дают 50", () => {
    expect(extractFactsRules("50% נכות", ["child_age_years"]).facts.disability_percent).toBe(50);
    expect(extractFactsRules("בן שלי מקבל נכות 50%", ["child_age_years"]).facts.disability_percent).toBe(50);
  });
});

describe("да/нет на иврите", () => {
  it("לא, לא צריך, אין дают false; כן, צריך, יש дают true", () => {
    for (const w of ["לא", "לא צריך", "אין"]) expect(extractFactsRules(w, ["needs_constant_supervision"]).facts.needs_constant_supervision).toBe(false);
    for (const w of ["כן", "צריך", "יש", "בטח"]) expect(extractFactsRules(w, ["needs_constant_supervision"]).facts.needs_constant_supervision).toBe(true);
  });
  it("слова, начинающиеся с «לא», не считаются отрицанием (לאומי)", () => {
    expect(extractFactsRules("לאומי", ["needs_constant_supervision"]).facts.needs_constant_supervision).toBeUndefined();
  });
  it("«כיתה רגילה» и «רגיל» — обычный класс, не специальное образование", () => {
    expect(extractFactsRules("כיתה רגילה", ["studies_in_special_education"]).facts.studies_in_special_education).toBe(false);
    expect(extractFactsRules("רגיל", ["studies_in_special_education"]).facts.studies_in_special_education).toBe(false);
    expect(extractFactsRules("חינוך מיוחד", ["household_income_monthly"]).facts.studies_in_special_education).toBe(true);
    expect(extractFactsRules("לא מיוחד", ["studies_in_special_education"]).facts.studies_in_special_education).toBe(false);
    expect(extractFactsRules("רגיל", ["needs_constant_supervision"]).facts.needs_constant_supervision).toBeUndefined();
  });
  it("«לא יודע» пропускает вопрос", () => {
    expect(extractFactsRules("לא יודע", ["household_income_monthly"]).skipped).toEqual(["household_income_monthly"]);
  });
  it("«нужен» отвечает да, «не нужен» нет", () => {
    expect(extractFactsRules("нужен", ["needs_constant_supervision"]).facts.needs_constant_supervision).toBe(true);
    expect(extractFactsRules("не нужен", ["needs_constant_supervision"]).facts.needs_constant_supervision).toBe(false);
  });
});
