import type { LlmPort, StructuredCall } from "../../llm/llm.port";
import type { AgentName, TalkerInput } from "../contracts";
import { AgentNotConnectedError } from "../contracts";
import { checkTalk, LlmTalker } from "./llm-talker";

const base: TalkerInput = {
  lang: "he",
  question: "מה מגיע לי?",
  brief: "Пособие для ребёнка-инвалида (קצבת ילד נכה): при 100% инвалидности 3 820 ₪. Проверено 2026-11-28.",
  status: "answered",
  facts: { disability_percent: 50 },
};

const make = (models: Partial<Record<AgentName, string[]>>, texts: string[]) => {
  let i = 0;
  const users: string[] = [];
  const llm: LlmPort = {
    modelsFor: (a) => models[a] ?? [],
    structured: async <T>(c: StructuredCall<T>): Promise<T> => {
      users.push(c.user);
      return c.schema.parse({ text: texts[Math.min(i++, texts.length - 1)] });
    },
    structuredWith: async () => {
      throw new Error("не используется");
    },
  };
  return { talker: new LlmTalker(llm), users };
};

describe("checkTalk", () => {
  it("число из справки проходит, выдуманное нет", () => {
    expect(checkTalk("עד 3820 ₪ ב-100%", base)).toEqual([]);
    expect(checkTalk("הקצבה היא 4500 ₪", base).join()).toContain("4500");
  });
  it("пустой и раздутый текст отклоняются", () => {
    expect(checkTalk("  ", base).length).toBeGreaterThan(0);
    expect(checkTalk("א".repeat(1300), base).length).toBeGreaterThan(0);
  });
});

describe("LlmTalker", () => {
  it("без модели не подключён", async () => {
    const { talker } = make({}, ["x"]);
    await expect(talker.speak(base)).rejects.toBeInstanceOf(AgentNotConnectedError);
  });

  it("хороший текст отдаёт, технические id убирает", async () => {
    const { talker } = make({ talker: ["m"] }, ["קצבת ילד נכה (disabled-child-allowance) מגיעה לפי אחוזי נכות, עד 3820 ₪ ב-100%."]);
    const text = await talker.speak(base);
    expect(text).toBe("קצבת ילד נכה מגיעה לפי אחוזי נכות, עד 3820 ₪ ב-100%.");
  });

  it("выдуманное число: одна переделка с замечанием, потом принимает", async () => {
    const { talker, users } = make({ talker: ["m"] }, ["הקצבה היא 4500 ₪", "הקצבה עד 3820 ₪"]);
    expect(await talker.speak(base)).toBe("הקצבה עד 3820 ₪");
    expect(users).toHaveLength(2);
    expect(users[1]).toContain("ОТКЛОНЁН");
  });

  it("дважды выдумал: исключение, а не ответ", async () => {
    const { talker } = make({ talker: ["m"] }, ["הקצבה היא 4500 ₪", "הקצבה היא 4700 ₪"]);
    await expect(talker.speak(base)).rejects.toThrow("не прошёл проверку");
  });
});
