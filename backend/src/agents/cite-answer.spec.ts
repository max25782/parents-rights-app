import { citeAnswer, letterFigures } from "./cite-answer";
import { documentHeader } from "./document-header";
import { lookupSettlement } from "./defaults/settlements";

describe("справочник городов", () => {
  it("Карней-Шомрон находится по ивриту и не путается с именем", () => {
    expect(lookupSettlement("קרני שומרון")?.slug).toBe("karnei-shomron");
    expect(lookupSettlement("דניאלה")).toBeNull();
  });
});

describe("ответ по документу", () => {
  it("первая строка называет тип, имя и период", () => {
    const header = documentHeader({
      lang: "he",
      kind: "medical",
      childName: "דניאלה",
      fields: [{ fieldKey: "benefit", value: "זו החלטה של הביטוח הלאומי על גמלת ילד נכה. מ-01/09/2026 עד 31/08/2027 נקבעו 50%." }],
    });
    expect(header).toBe("זה מכתב על גמלת ילד נכה על שם דניאלה, לתקופה 01/09/2026–31/08/2027.");
  });

  it("periodOf пропускает только дату, которую принимает parseDocumentDate", () => {
    const invalid = documentHeader({
      lang: "he",
      kind: "medical",
      childName: "דניאלה",
      fields: [
        { fieldKey: "benefit", value: "זו החלטה של הביטוח הלאומי על גמלת ילד נכה. מ-02/90/2026 עד 31/08/2027 נקבעו 50%." },
        { fieldKey: "decision_date", value: "02.90.03" },
      ],
    });
    expect(invalid).not.toContain("02/90/2026");
    expect(invalid).not.toContain("02.90.03");
    expect(invalid).not.toContain("לתקופה");
  });
});

describe("цифры только с источником", () => {
  it("цифру из письма помечает как письмо, цифру без источника убирает", () => {
    const letter = citeAnswer({
      text: "נקבעו 50%. אפשר לערער תוך 90 יום.",
      lang: "he",
      sourceUrls: [],
      letterFigures: letterFigures([{ value: "זו החלטה. מ-01/09/2026 עד 31/08/2027 נקבעו 50%. ערעור תוך 90 יום." }]),
    });
    expect(letter).toContain("לפי המכתב שלכם");
    expect(letter).toContain("50%");
    const bare = citeAnswer({ text: "Можно обжаловать в течение 90 дней.", lang: "ru", sourceUrls: [], letterFigures: [] });
    expect(bare).not.toContain("90");
    expect(bare).toContain("Битуах Леуми");
    const sourced = citeAnswer({ text: "Пособие 1500.", lang: "ru", sourceUrls: ["https://www.btl.gov.il/benefit"], letterFigures: [] });
    expect(sourced).toContain("1500");
    expect(sourced).toContain("https://www.btl.gov.il/benefit");
  });
});
