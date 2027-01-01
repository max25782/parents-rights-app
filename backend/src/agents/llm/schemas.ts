import { z } from "zod";

/** Модель иногда отдаёт массив строкой с JSON или одиночным объектом: разбираем; мусор считаем пустым списком (для эксперта это безопасно: ответ без утверждений станет no_data). */
export const arr = <T extends z.ZodType>(item: T) =>
  z.preprocess((v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) return [v];
    if (typeof v !== "string") return v;
    try {
      const j = JSON.parse(v.trim() || "[]");
      return j && typeof j === "object" && !Array.isArray(j) ? [j] : j;
    } catch {
      return [];
    }
  }, z.array(item));

export const ExpertAnswer = z.object({
  status: z
    .enum(["answered", "needs_info", "no_data", "out_of_scope"])
    .describe("answered: ответ найден в материалах; needs_info: ответ зависит от факта о семье, которого нет в профиле; no_data: в материалах ответа нет; out_of_scope: вопрос не про права/льготы (медицина, юридическая оценка) либо ложная посылка без подтверждения"),
  answerRu: z.string().describe("Справка для агента-рассказчика (не сообщение родителю): по-русски, короткие пункты, до 900 символов, без обращения и приветствий, без markdown. Для no_data начинай с «В базе нет данных»; для непроверяемого утверждения начинай с «Нет подтверждения»"),
  claims: arr(
    z.object({
      text: z.string().describe("Одно фактическое утверждение из ответа (цифра, условие, срок, шаг) по-русски"),
      slug: z.string().describe("slug льготы из материалов"),
      quoteHe: z.string().describe("Дословная цитата на иврите из материалов, подтверждающая утверждение; копировать без изменений"),
    }),
  ).describe("Все фактические утверждения ответа с подтверждением. Для no_data и out_of_scope пусто"),
  missingInfo: arr(z.string()).describe("Что нужно уточнить у родителя (по-русски), если от этого зависит ответ"),
});
export type ExpertAnswer = z.infer<typeof ExpertAnswer>;

export const ISSUES = ["none", "wrong_number", "wrong_city", "unsupported_claim", "contradicts_evidence", "overgeneralization", "overpromise", "wrong_benefit", "out_of_scope", "missing_caveat", "other"] as const;

export const CheckResult = z.object({
  verdict: z.enum(["approve", "needs_caveat", "reject"]).describe("approve: все утверждения подтверждены, оговорки есть; needs_caveat: факты верны, но не хватает оговорки о дате/условиях; reject: есть неверное, неподтверждённое, чужой город, обещание или медицина"),
  issue: z.enum(ISSUES).describe("Главная проблема; none, если approve"),
  problems: arr(
    z.object({
      claimId: z.string().describe("id утверждения из списка CLAIMS, например c1"),
      claim: z.string().describe("Проблемное утверждение из ответа"),
      issue: z.enum(ISSUES),
      explanation: z.string().describe("Что не так и что сказано в доказательствах, по-русски"),
    }),
  ),
  caveatRu: z.string().describe("Оговорка, которую нужно добавить к ответу (для needs_caveat), иначе пустая строка"),
});
export type CheckResult = z.infer<typeof CheckResult>;

export const TalkerOut = z.object({
  text: z.string().describe("Сообщение родителю на нужном языке: простые слова, без markdown, до 700 символов, только факты из справки"),
});
export type TalkerOut = z.infer<typeof TalkerOut>;
