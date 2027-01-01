import { stripSlugs } from "../agent-orchestrator";
import { searchQuery } from "./llm-expert";

describe("stripSlugs", () => {
  it("убирает slug в скобках и оставляет остальной текст", () => {
    expect(stripSlugs("תעודת נכה (disability-certificate) – אם הילד מקבל")).toBe("תעודת נכה – אם הילד מקבל");
    expect(stripSlugs("התאמות (karnei-shomron-accessibility-accommodations-student-parent) לתלמיד")).toBe("התאמות לתלמיד");
  });
  it("не трогает обычные скобки и числа", () => {
    expect(stripSlugs("תוקף (7 שנים) ו-(50%)")).toBe("תוקף (7 שנים) ו-(50%)");
  });
});

describe("searchQuery", () => {
  it("добавляет слова из профиля к общему вопросу", () => {
    const q = searchQuery("מה מגיע לי?", { facts: { diagnosis: "adhd", disability_percent: 50 }, residence: "karnei-shomron", childId: null });
    expect(q).toContain("מה מגיע לי?");
    expect(q).toContain("קצבת ילד נכה");
    expect(q).toContain("ADHD");
  });
  it("без профиля возвращает вопрос как есть", () => {
    expect(searchQuery("כמה זה?", { facts: {}, residence: undefined, childId: null })).toBe("כמה זה?");
  });
});
