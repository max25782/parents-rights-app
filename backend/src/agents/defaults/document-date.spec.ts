import { fieldsFromText } from "./local-pdf-reader";
import { parseDocumentDate } from "./document-date";
import { composeFollowup } from "../../documents/document-followup";

describe("дата документа", () => {
  it("02.90.03 не принимается", () => {
    expect(parseDocumentDate("02.90.03")).toBeNull();
    const read = fieldsFromText("מסמך רפואי. תאריך 02.90.03");
    expect(read.fields.find((field) => field.fieldKey === "decision_date")?.value).toBe("unknown");
    expect(read.fields.find((field) => field.fieldKey === "decision_date")?.quote).toBe("02.90.03");
    expect(read.fields.some((field) => field.value === "02.90.03")).toBe(false);
    const text = composeFollowup({
      lang: "ru",
      childName: "Daniela",
      documents: [{ id: "m", kind: "medical", status: "NEEDS_REVIEW", failureCode: null, fields: read.fields }],
      benefits: [],
    });
    expect(text).toContain("дата не распознана");
  });

  it("верная дата проходит", () => {
    expect(parseDocumentDate("01/09/2026")).toBe("01/09/2026");
  });
});

describe("автоответ после документов", () => {
  it("сумма и срок только с письмом или ссылкой", () => {
    const text = composeFollowup({
      lang: "ru",
      childName: "Daniela",
      documents: [
        {
          id: "1",
          kind: "other",
          status: "NEEDS_REVIEW",
          failureCode: null,
          fields: [{ fieldKey: "benefit", value: "החלטה של הביטוח הלאומי מ-01/09/2026 עד 31/08/2027. קצבה חודשית 1,500 ₪." }],
        },
      ],
      benefits: [
        {
          slug: "disabled-child",
          nameHe: "קצבת ילד נכה",
          nameRu: "Пособие",
          provider: "btl",
          jurisdiction: "national",
          version: 1,
          verdict: "likely",
          missingFacts: [],
          data: { amounts: [{ value: "1 500 ₪ в месяц" }] },
          sources: [{ url: "https://example.test/benefit", anchor: "a", quote: "q" }],
        },
      ],
    });
    for (const line of text.split("\n")) {
      if (!/\d/.test(line) || !/(₪|%|\d{2}\/\d{2}\/\d{4})/.test(line)) continue;
      expect(line.includes("по вашему письму") || /https?:\/\//.test(line) || line.includes("Daniela")).toBe(true);
    }
  });

  it("одинаковая сумма письма внутри документа пишется один раз", () => {
    const text = composeFollowup({
      lang: "ru",
      childName: "Daniela",
      documents: [
        {
          id: "1",
          kind: "other",
          status: "NEEDS_REVIEW",
          failureCode: null,
          fields: [{ fieldKey: "benefit", value: "החלטה של הביטוח הלאומי. קצבה 1,500 ₪. לתשלום 1,500 ₪." }],
        },
      ],
      benefits: [],
    });
    expect(text.match(/1,500 ₪/g)).toHaveLength(1);
  });

  it("автоответ проходит citeAnswer: цифра из полей пачки остаётся, чужая без ссылки нет", () => {
    const text = composeFollowup({
      lang: "ru",
      childName: "Daniela",
      documents: [
        {
          id: "1",
          kind: "medical",
          status: "NEEDS_REVIEW",
          failureCode: null,
          fields: [{ fieldKey: "disability_percent", value: "50", quote: "50%" }, { fieldKey: "benefit", value: "מסמך רפואי" }],
        },
      ],
      benefits: [
        {
          slug: "no-url",
          nameHe: "קצבה",
          nameRu: "Пособие без ссылки",
          provider: "btl",
          jurisdiction: "national",
          version: 1,
          verdict: "likely",
          missingFacts: [],
          data: { amounts: [{ value: "9999 ₪" }] },
          sources: [],
        },
      ],
    });
    expect(text).toContain("50%");
    expect(text).toContain("по вашему письму");
    expect(text).not.toContain("9999");
  });
});
