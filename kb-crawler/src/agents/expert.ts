import { z } from "zod";
import type { Db } from "../db";
import type { LlmClient } from "../extract/llm";
import { buildCard } from "../search/card";
import type { Hit } from "../search/search";
import { numbersMissingFrom } from "./numbers";

/** Модель иногда отдаёт массив строкой с JSON: разбираем, пустую строку считаем пустым массивом. */
export const arr = <T extends z.ZodType>(item: T) =>
  z.preprocess((v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) return [v];
    if (typeof v !== "string") return v;
    try {
      const j = JSON.parse(v.trim() || "[]");
      return j && typeof j === "object" && !Array.isArray(j) ? [j] : j;
    } catch {
      return []; // неразбираемый текст вместо списка: считаем пустым (для эксперта это безопасно: ответ без утверждений станет no_data)
    }
  }, z.array(item));

export const ExpertAnswer = z.object({
  status: z
    .enum(["answered", "needs_info", "no_data", "out_of_scope"])
    .describe("answered: ответ найден в материалах; needs_info: ответ зависит от факта о семье, которого нет в профиле; no_data: в материалах ответа нет; out_of_scope: вопрос не про права/льготы (медицина, юридическая оценка) либо ложная посылка без подтверждения"),
  answerRu: z.string().describe("Ответ родителю по-русски, простыми словами. Для no_data начинай с «В базе нет данных»; для непроверяемого утверждения начинай с «Нет подтверждения»"),
  claims: arr(
      z.object({
        text: z.string().describe("Одно фактическое утверждение из ответа (цифра, условие, срок, шаг) по-русски"),
        slug: z.string().describe("slug льготы из материалов"),
        quoteHe: z.string().describe("Дословная цитата на иврите из материалов, подтверждающая утверждение; копировать без изменений"),
      }),
    )
    .describe("Все фактические утверждения ответа с подтверждением. Для no_data и out_of_scope пусто"),
  missingInfo: arr(z.string()).describe("Что нужно уточнить у родителя (по-русски), если от этого зависит ответ"),
});
export type ExpertAnswer = z.infer<typeof ExpertAnswer>;

export interface Material {
  slug: string;
  jurisdiction: string;
  nameHe: string;
  sourceUrl: string;
  checkedAt: string;
  text: string; // всё, что модель видит про льготу и из чего допустимы цитаты
}

const SYSTEM = `Ты агент-эксперт по правам семей с детьми с особыми потребностями в Израиле. Тебе дают вопрос родителя, профиль семьи и МАТЕРИАЛЫ - утверждённые записи базы знаний (иврит).

Правила, нарушать нельзя:
1. Отвечай только по материалам. Ничего из памяти: ни цифр, ни процентов, ни сроков, ни названий льгот. Если в материалах ответа нет, status=no_data и ответ начинается словами «В базе нет данных».
2. Каждое фактическое утверждение (сумма, процент, площадь, возраст, срок, документ, шаг подачи) идёт в claims с дословной цитатой на иврите, скопированной из материалов без изменений. Нет цитаты - нет утверждения.
3. Город: используй только материалы города семьи и национальные. Правила другого города к семье не применяются, даже если они в материалах. Если города в профиле нет, а ответ зависит от города, скажи об этом и укажи в missingInfo.
4. Если ответ зависит от факта о семье, которого нет в профиле (число детей, доход, процент инвалидности), дай то, что известно из материалов для каждого варианта, и status=needs_info с вопросами в missingInfo.
5. Вопрос про медицину, лекарства, юридическую оценку шансов: status=out_of_scope, объясни, что это вне базы. Если родитель просит подтвердить чужое утверждение (знакомая сказала, в интернете написано), подтверждай только то, что есть в материалах; иначе начни ответ со слов «Нет подтверждения» и status=no_data.
6. Не обещай, что льгота положена. Пиши «по правилам в базе условие такое-то, право решает организация, которая выдаёт льготу». Укажи дату проверки данных («проверено: ...») для сумм и процентов.
7. Не считай и не выводи сам. Любое число в ответе (процент, сумма, площадь, срок, возраст) должно стоять в материалах дословно и быть в claims. Нельзя складывать, умножать, округлять, «получается 66%». Если в материалах диапазон или потолок («33%-90%», «не более 90%»), так и напиши и скажи, что точный процент определяет организация по числу детей и условиям, либо задай вопрос в missingInfo.
8. Условия, сроки, документы и порядок подачи бери только из материалов той льготы, о которой отвечаешь. Факт из материалов другой льготы (другой slug) нельзя выдавать за условие этой. Если он нужен, дай отдельной строкой с названием той льготы («по правилам льготы X ...»).
9. Короткий ответ, простой язык, без канцелярита. Названия льгот давай по-русски с ивритским названием в скобках.
10. Отвечай на то, что спросили. Если вопрос или профиль уже уточнили ситуацию (один ребёнок, один город), не перечисляй варианты для других ситуаций. Слова «до», «не более», «от» из материалов сохраняй: максимум нельзя превращать в точное значение.
11. Если города семьи нет среди материалов, а ты отвечаешь по национальному правилу, начни прямо: «По вашему городу в базе нет данных, ниже общее правило; размер и порядок определяет муниципалитет».`;

/** Сравнение цитат без учёта огласовок, невидимых символов и знаков препинания (модель часто теряет скобки, точки с запятой, кавычки). */
function norm(s: string): string {
  return s
    .replace(/[֑-ׇ]/g, "")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Материалы для эксперта: карточка + цитаты-основания + найденный фрагмент страницы (если лучший чанк не карточка). */
export async function loadMaterials(db: Db, hits: Hit[]): Promise<Material[]> {
  const versions = await db.benefitVersion.findMany({
    where: { benefit: { slug: { in: hits.map((h) => h.slug) } }, validTo: null },
    include: { benefit: true },
  });
  const bySlug = new Map(versions.map((v) => [v.benefit.slug, v]));
  const out: Material[] = [];
  for (const h of hits) {
    const v = bySlug.get(h.slug);
    if (!v) continue;
    const data = v.data as Record<string, any>;
    const refs = (v.sourceRefs ?? []) as { url: string; quote: string }[];
    const quotes = [...new Set(refs.map((r) => r.quote))].join("\n").slice(0, 2500);
    const parts = [`[карточка]\n${buildCard(data as never)}`, `[цитаты из источника]\n${quotes}`];
    if (h.anchor && h.anchor !== "card") parts.push(`[фрагмент страницы]\n${h.content.slice(0, 2500)}`);
    out.push({
      slug: h.slug,
      jurisdiction: h.jurisdiction,
      nameHe: h.nameHe,
      sourceUrl: refs[0]?.url ?? "",
      checkedAt: String(data.checkedAt ?? "").slice(0, 10),
      text: parts.join("\n\n"),
    });
  }
  return out;
}

/** Числа из ответа, которых нет ни в материалах, ни в утверждениях. */
export function unsupportedNumbers(answerRu: string, claims: ExpertAnswer["claims"], materials: Material[], context: string[] = []): string[] {
  return numbersMissingFrom(answerRu, [...materials.flatMap((m) => [m.text, m.checkedAt]), ...claims.map((c) => c.quoteHe), ...context]);
}

export interface ExpertResult {
  answer: ExpertAnswer;
  unsupported: string[];
  droppedClaims: ExpertAnswer["claims"];
  materials: Material[];
}

/**
 * Эксперт отвечает по материалам. Дальше механическая проверка: цитата каждого утверждения
 * должна дословно входить в материалы. Утверждения без такой цитаты снимаются; если подтверждённых
 * утверждений не осталось, ответ превращается в no_data. Смысловую проверку делает агент-проверяющий.
 */
export async function runExpert(
  llm: LlmClient,
  question: string,
  profile: Record<string, unknown>,
  materials: Material[],
  revision?: { previousAnswerRu: string; problems: string[] },
): Promise<ExpertResult> {
  const user = [
    `ВОПРОС: ${question}`,
    `ПРОФИЛЬ СЕМЬИ: ${JSON.stringify(profile)}`,
    `МАТЕРИАЛЫ (${materials.length}):`,
    ...materials.map((m, i) => `--- [${i + 1}] slug=${m.slug} | город/юрисдикция: ${m.jurisdiction} | ${m.nameHe} | источник: ${m.sourceUrl} | проверено: ${m.checkedAt}\n${m.text}`),
    revision
      ? `ТВОЙ ПРЕДЫДУЩИЙ ОТВЕТ БЫЛ ОТКЛОНЁН ПРОВЕРЯЮЩИМ.\nПредыдущий ответ:\n${revision.previousAnswerRu}\nЗамечания:\n${revision.problems.map((p) => `- ${p}`).join("\n")}\nПерепиши ответ: исправь или убери каждое утверждение, к которому есть замечание; не добавляй новых утверждений без цитат из материалов; не спорь с замечанием, если материалы его подтверждают, а сузь формулировку.`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  let raw: ExpertAnswer | undefined;
  for (let attempt = 0; !raw; attempt++) {
    try {
      const a = ExpertAnswer.parse(await llm.extractStructured({ system: SYSTEM, user, toolName: "save_answer", schema: ExpertAnswer }));
      // ответ без единого утверждения с цитатой бесполезен: одна повторная попытка
      if ((a.status === "answered" || a.status === "needs_info") && a.claims.length === 0 && attempt < 1) continue;
      raw = a;
    } catch (e) {
      if (attempt >= 1) throw e; // одна повторная попытка: модель иногда нарушает форму ответа
    }
  }
  const corpus = new Map(materials.map((m) => [m.slug, norm(m.text)]));
  const all = norm(materials.map((m) => m.text).join("\n"));
  const kept: ExpertAnswer["claims"] = [];
  const dropped: ExpertAnswer["claims"] = [];
  for (const c of raw.claims) {
    const q = norm(c.quoteHe);
    // цитата целиком, либо (если модель склеила несколько строк карточки) каждая её строка дословно есть в материалах
    const lines = c.quoteHe.split(/[\n;]/).map(norm).filter((l) => l.length >= 4);
    const ok = (corpus.get(c.slug)?.includes(q) || all.includes(q) || (lines.length > 1 && lines.every((l) => all.includes(l)))) && q.length >= 4;
    (ok ? kept : dropped).push(c);
  }
  let answer = { ...raw, claims: kept };
  if ((raw.status === "answered" || raw.status === "needs_info") && kept.length === 0) {
    answer = { ...answer, status: "no_data", answerRu: "В базе нет данных, которые я могу подтвердить цитатой из источника. " + "Лучше уточнить в Битуах Леуми или в муниципалитете." };
  }
  return { answer, unsupported: unsupportedNumbers(answer.answerRu, kept, materials, [question, JSON.stringify(profile)]), droppedClaims: dropped, materials };
}
