import { z } from "zod";

/**
 * Факты о семье, которые знает интервьюер. Только они допустимы в критериях права.
 * Список растёт вместе с интервью: новая переменная = новый вопрос родителю.
 */
export const FACT_CATALOG = [
  "child_age_years",
  "child_age_months",
  "child_age_days", // для порогов вида «с 91 дня»
  "diagnosis", // код диагноза: adhd, autism, ...
  "disability_percent",
  "needs_constant_supervision",
  "household_income_monthly",
  "parents_count",
  "is_single_parent",
  "children_count",
  "residence", // код общины
  "studies_in_special_education",
  "is_employed",
] as const;

const OPS = new Set(["and", "or", "!", "==", "!=", "<", "<=", ">", ">=", "in", "var"]);

/** Подтверждение из источника: дословная цитата + секция, где она найдена. */
export const Evidence = z.object({
  quote: z.string().min(6).describe("Дословная цитата на иврите, скопированная из текста секции без изменений"),
  anchor: z.string().describe("Якорь секции, из которой взята цитата"),
});
export type Evidence = z.infer<typeof Evidence>;

const Evidenced = z.object({ text: z.string().min(1), evidence: Evidence });

export const BenefitDraft = z.object({
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).describe("Латиница, kebab-case, например 'disabled-child-allowance'"),
  nameHe: z.string().min(2).describe("Название на иврите ровно так, как оно написано в тексте"),
  provider: z.string().optional().describe("Кто выдаёт: btl, moe, tax, ..."),
  category: z.string().optional(),
  summary: Evidenced.optional(),
  eligibility: z.array(
    Evidenced.extend({
      criteria: z.unknown().optional().describe("json-logic: только операторы и переменные из каталога; если не выразить, опусти"),
    }),
  ),
  amounts: z.array(z.object({ label: z.string(), value: z.string(), asOf: z.string().optional().describe("Дата или период, к которому относится сумма, дословно из текста"), evidence: Evidence })),
  requiredDocuments: z.array(Evidenced),
  howToApply: z.array(
    Evidenced.extend({
      kind: z.enum(["online", "mail", "branch", "phone", "other"]),
      url: z.string().optional(),
    }),
  ),
  deadlines: z.array(Evidenced),
  appeal: Evidenced.extend({ deadlineText: z.string().optional() }).optional(),
});
export type BenefitDraft = z.infer<typeof BenefitDraft>;

export const ExtractionResult = z.object({
  benefits: z.array(BenefitDraft).describe("Пусто, если на странице нет описания конкретной льготы или права"),
});
export type ExtractionResult = z.infer<typeof ExtractionResult>;

/** Проверка json-logic: только известные операторы и переменные из каталога. */
export function validateCriteria(node: unknown, path = "criteria"): string[] {
  if (node === null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap((n, i) => validateCriteria(n, `${path}[${i}]`));
  const entries = Object.entries(node as Record<string, unknown>);
  if (entries.length !== 1) return [`${path}: ожидался ровно один оператор`];
  const [op, arg] = entries[0];
  if (!OPS.has(op)) return [`${path}: неизвестный оператор «${op}»`];
  if (op === "var") {
    return typeof arg === "string" && (FACT_CATALOG as readonly string[]).includes(arg)
      ? []
      : [`${path}: переменной «${String(arg)}» нет в каталоге`];
  }
  return validateCriteria(arg, `${path}.${op}`);
}
