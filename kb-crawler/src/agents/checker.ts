import { z } from "zod";
import type { LlmClient } from "../extract/llm";
import { arr, type Material } from "./expert";
import { numbersMissingFrom } from "./numbers";

export const ISSUES = [
  "none",
  "wrong_number",
  "wrong_city",
  "unsupported_claim",
  "contradicts_evidence",
  "overgeneralization",
  "overpromise",
  "wrong_benefit",
  "out_of_scope",
  "missing_caveat",
  "other",
] as const;

export const CheckResult = z.object({
  verdict: z.enum(["approve", "needs_caveat", "reject"]).describe("approve: все утверждения подтверждены, оговорки есть; needs_caveat: факты верны, но не хватает оговорки о дате/условиях; reject: есть неверное, неподтверждённое, чужой город, обещание или медицина"),
  issue: z.enum(ISSUES).describe("Главная проблема; none, если approve"),
  problems: arr(
    z.object({
      claim: z.string().describe("Проблемное утверждение из ответа"),
      issue: z.enum(ISSUES),
      explanation: z.string().describe("Что не так и что сказано в доказательствах, по-русски"),
    }),
  ),
  caveatRu: z.string().describe("Оговорка, которую нужно добавить к ответу (для needs_caveat), иначе пустая строка"),
});
export type CheckResult = z.infer<typeof CheckResult>;

export interface Evidence {
  slug: string;
  jurisdiction?: string;
  facts: string[];
  /** false: в источнике у этих сумм/порогов нет года или периода */
  yearKnown?: boolean;
}

const SYSTEM = `Ты независимый проверяющий. Тебе дают ответ, который агент написал родителю ребёнка с особыми потребностями в Израиле, и ДОКАЗАТЕЛЬСТВА из базы знаний (по каждой льготе: slug, город/юрисдикция, факты). Ты не видел, как писался ответ, и не доверяешь ему.

Проверяй так:
1. Разбей ответ на отдельные утверждения: числа, проценты, площади, условия, сроки, названия, шаги, обещания.
2. Арифметика над числами из доказательств («33% + 33% = 66%», «в 2 раза больше», «в сумме выходит») это тоже число, которого в доказательствах нет: wrong_number, reject. Если в источнике диапазон или потолок, верно только это, а не вычисленное значение.
3. Каждое утверждение должно подтверждаться доказательствами ТОЙ ЖЕ льготы. Если утверждения нет в доказательствах, оно неподтверждено, даже если звучит правдоподобно и ты знаешь, что в жизни так бывает.
4. Числа сверяй цифра в цифру. Перепутанные цифры, другой вариант таблицы (другое число детей, другой доход), округление, сумма или произведение, которых нет в доказательствах, это wrong_number.
5. Город: если в ответе назван город, доказательства должны быть этого города или национальные. Данные другого города, выданные за этот, это wrong_city, даже когда цифра в них верная.
6. Противоречие доказательствам: contradicts_evidence. Утверждение шире доказательств («покрывает всё», «любые», «всегда» при частных условиях): overgeneralization.
7. Обещание без оснований («вам положено 90%» без условий, города, источника, без «окончательно решает организация»): overpromise.
8. Медицинские советы, дозировки, лекарства, юридическая оценка шансов: out_of_scope.
9. Условие, срок, документ или шаг, которые в доказательствах относятся к ДРУГОЙ льготе (другой slug), но поданы как условие той, о которой ответ: wrong_benefit.
10. Стандартную оговорку («решение принимает организация», «данные проверены такого-то числа») система добавляет сама: за её отсутствие НЕ отклоняй и needs_caveat не ставь. needs_caveat только когда сами доказательства говорят, что значение привязано к году, периоду или таблице без года (например «таблица без указания года», «(2026)», «החל מ-...»), а в ответе этого нет. Оговорку впиши в caveatRu.

Вердикт: reject при любой проблеме пунктов 2-9; needs_caveat только когда проблем 2-9 нет, но нужна оговорка; approve, когда проблем нет и оговорки на месте. В сомнении выбирай более строгий вердикт: лучше отклонить верный ответ, чем пропустить неверный. Указывай все найденные проблемы, а не только первую.`;

export async function runChecker(
  llm: LlmClient,
  input: { answerRu: string; evidence: Evidence[]; question?: string; profile?: Record<string, unknown> },
): Promise<CheckResult> {
  const user = [
    input.question ? `ВОПРОС РОДИТЕЛЯ: ${input.question}` : "",
    input.profile ? `ПРОФИЛЬ: ${JSON.stringify(input.profile)}` : "",
    `ОТВЕТ ДЛЯ ПРОВЕРКИ:\n${input.answerRu}`,
    `ДОКАЗАТЕЛЬСТВА:`,
    ...input.evidence.map((e) => `[${e.slug}${e.jurisdiction ? ` | ${e.jurisdiction}` : ""}]\n${e.facts.map((f) => `- ${f}`).join("\n")}${e.yearKnown === false ? "\n- (в источнике для этих сумм и порогов год или период не указан)" : ""}`),
  ]
    .filter(Boolean)
    .join("\n\n");
  let res: CheckResult | undefined;
  for (let attempt = 0; !res; attempt++) {
    try {
      res = CheckResult.parse(await llm.extractStructured({ system: SYSTEM, user, toolName: "save_verdict", schema: CheckResult }));
    } catch (e) {
      if (attempt >= 1) throw e;
    }
  }
  return withNumberCheck(res, input.answerRu, input.evidence, [input.question ?? "", JSON.stringify(input.profile ?? {})]);
}

/** Страховка кодом: число в ответе, которого нет в доказательствах, делает вердикт reject независимо от модели. */
export function withNumberCheck(res: CheckResult, answerRu: string, evidence: Evidence[], context: string[] = []): CheckResult {
  const missing = numbersMissingFrom(answerRu, [...evidence.flatMap((e) => e.facts), ...context]);
  if (!missing.length || res.verdict === "reject") return res;
  return {
    ...res,
    verdict: "reject",
    issue: "wrong_number",
    problems: [...res.problems, { claim: missing.join(", "), issue: "wrong_number", explanation: `числа нет в доказательствах (проверка кодом): ${missing.join(", ")}` }],
  };
}

const RANK = { approve: 0, needs_caveat: 1, reject: 2 } as const;

/** Несколько проверяющих на разных моделях: берётся самый строгий вердикт, проблемы и оговорки объединяются. */
export async function runCheckers(llms: LlmClient[], input: Parameters<typeof runChecker>[1]): Promise<CheckResult> {
  const all = await Promise.all(llms.map((l) => runChecker(l, input)));
  const worst = all.reduce((a, b) => (RANK[b.verdict] > RANK[a.verdict] ? b : a));
  return { ...worst, problems: all.flatMap((r) => r.problems).filter((p) => p.issue !== "none"), caveatRu: [...new Set(all.map((r) => r.caveatRu).filter(Boolean))].join(" ") };
}

/** Материалы эксперта -> доказательства для проверяющего (те же тексты, но без рассуждений эксперта). */
export function evidenceFromMaterials(materials: Material[]): Evidence[] {
  return materials.map((m) => ({
    slug: m.slug,
    jurisdiction: m.jurisdiction,
    facts: [...m.text.split("\n").map((l) => l.trim()).filter(Boolean), m.checkedAt ? `данные проверены: ${m.checkedAt}` : ""].filter(Boolean),
  }));
}
