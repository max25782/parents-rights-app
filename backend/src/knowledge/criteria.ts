/**
 * Вычислитель критериев права (json-logic, подмножество) с тремя значениями:
 * true / false / UNKNOWN. Нет факта о семье = UNKNOWN, а не «не положено».
 * Модель сюда не вмешивается: решает только этот код.
 */
import { diagnosisCodes } from "./fact-catalog";

export const UNKNOWN = Symbol("unknown");
export type Tri = boolean | typeof UNKNOWN;
export type Facts = Record<string, unknown>;

type Value = unknown | typeof UNKNOWN;

const isNode = (n: unknown): n is Record<string, unknown> =>
  n !== null && typeof n === "object" && !Array.isArray(n);

function value(node: unknown, facts: Facts): Value {
  if (Array.isArray(node)) return node.map((n) => value(n, facts));
  if (!isNode(node)) return node;
  const [op, arg] = Object.entries(node)[0] ?? [];
  if (op === "var") {
    const key = String(arg);
    if (key === "diagnosis") {
      const codes = diagnosisCodes(facts);
      return codes.length ? codes : UNKNOWN;
    }
    return facts[key] === undefined || facts[key] === null ? UNKNOWN : facts[key];
  }
  return evalNode(node, facts);
}

const hasUnknown = (xs: Value[]) => xs.some((x) => x === UNKNOWN);

export function evalNode(node: unknown, facts: Facts): Tri {
  if (!isNode(node)) return Boolean(node);
  const entries = Object.entries(node);
  if (entries.length !== 1) throw new Error("ожидался ровно один оператор");
  const [op, arg] = entries[0];
  const args = (Array.isArray(arg) ? arg : [arg]) as unknown[];

  switch (op) {
    case "and": {
      const r = args.map((a) => evalNode(a, facts));
      if (r.includes(false)) return false; // одно точное «нет» перевешивает неизвестное
      return r.includes(UNKNOWN) ? UNKNOWN : true;
    }
    case "or": {
      const r = args.map((a) => evalNode(a, facts));
      if (r.includes(true)) return true;
      return r.includes(UNKNOWN) ? UNKNOWN : false;
    }
    case "!": {
      const r = evalNode(args[0], facts);
      return r === UNKNOWN ? UNKNOWN : !r;
    }
    case "var": {
      const v = value(node, facts);
      return v === UNKNOWN ? UNKNOWN : Boolean(v);
    }
    case "==":
    case "!=":
    case "<":
    case "<=":
    case ">":
    case ">=": {
      const [a, b] = args.map((x) => value(x, facts));
      if (hasUnknown([a, b])) return UNKNOWN;
      if ((op === "==" || op === "!=") && (Array.isArray(a) || Array.isArray(b))) {
        const list = (Array.isArray(a) ? a : b) as unknown[];
        const other = Array.isArray(a) ? b : a;
        const hit = list.some((item) => item === other);
        return op === "==" ? hit : !hit;
      }
      switch (op) {
        case "==": return a === b;
        case "!=": return a !== b;
        case "<": return (a as number) < (b as number);
        case "<=": return (a as number) <= (b as number);
        case ">": return (a as number) > (b as number);
        default: return (a as number) >= (b as number);
      }
    }
    case "in": {
      const [needle, haystack] = args.map((x) => value(x, facts));
      if (hasUnknown([needle, haystack])) return UNKNOWN;
      if (Array.isArray(needle)) {
        return needle.some((item) => (Array.isArray(haystack) ? haystack.includes(item) : String(haystack).includes(String(item))));
      }
      return Array.isArray(haystack) ? haystack.includes(needle) : String(haystack).includes(String(needle));
    }
    default:
      throw new Error(`неизвестный оператор «${op}»`);
  }
}

/** Все факты, которые упомянуты в критериях. */
export function varsIn(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach((n) => varsIn(n, out));
  else if (isNode(node)) {
    for (const [op, arg] of Object.entries(node)) {
      if (op === "var") out.add(String(arg));
      else varsIn(arg, out);
    }
  }
  return out;
}

/**
 * Условия отдельных оснований лежат в data.eligibility[*].criteria, а общий критерий пуст.
 * Как они связаны (любое из оснований или все сразу), в данных не записано, поэтому «положено» отсюда выводить нельзя.
 * Отсеять можно безопасно при любой связи: если ложны все условия, льгота точно не подходит.
 * Иначе «неизвестно», а недостающие факты идут в вопросы интервью.
 */
export function verdictOfVersion(criteria: unknown, data: unknown, facts: Facts): { verdict: Verdict; missing: string[] } {
  const top = verdictOf(criteria, facts);
  if (isNode(criteria) && Object.keys(criteria).length > 0) return top;
  const items = isNode(data) && Array.isArray(data.eligibility) ? (data.eligibility as unknown[]) : [];
  const conds = items.map((e) => (isNode(e) ? e.criteria : undefined)).filter((c) => isNode(c) && Object.keys(c).length > 0);
  if (conds.length === 0) return { verdict: "unknown", missing: [] };
  const results: Tri[] = [];
  const vars = new Set<string>();
  for (const c of conds) {
    try {
      results.push(evalNode(c, facts));
      varsIn(c, vars);
    } catch {
      return { verdict: "unknown", missing: [] }; // непонятное условие: не гадаем
    }
  }
  if (results.every((r) => r === false)) return { verdict: "unlikely", missing: [] };
  return { verdict: "unknown", missing: [...vars].filter((k) => factMissing(k, facts)) };
}

function factMissing(key: string, facts: Facts): boolean {
  if (key === "diagnosis") return diagnosisCodes(facts).length === 0;
  return facts[key] === undefined || facts[key] === null;
}

export type Verdict = "likely" | "unlikely" | "unknown";

/** Пустые критерии ({}) значат «условий не извлечено»: это не «положено всем». */
export function verdictOf(criteria: unknown, facts: Facts): { verdict: Verdict; missing: string[] } {
  if (!isNode(criteria) || Object.keys(criteria).length === 0) return { verdict: "unknown", missing: [] };
  const r = evalNode(criteria, facts);
  const missing = [...varsIn(criteria)].filter((k) => factMissing(k, facts));
  return { verdict: r === UNKNOWN ? "unknown" : r ? "likely" : "unlikely", missing };
}
