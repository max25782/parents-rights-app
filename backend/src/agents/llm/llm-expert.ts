import { Inject, Injectable, Logger } from "@nestjs/common";
import { z } from "zod";
import { buildMaterialCard, splitSections } from "../../knowledge/sections";
import { KnowledgeService } from "../../knowledge/knowledge.service";
import { diagnosisCodes } from "../../knowledge/fact-catalog";
import { fuseRanks, RETRIEVER, type Hit, type Retriever } from "../../knowledge/retriever";
import { LLM, type LlmPort } from "../../llm/llm.port";
import type { DocumentInput, Evidence, ExpertOutput, FamilyProfile, RightsExpertAgent } from "../contracts";
import { numberClaims, sourcesForClaims, withVerifiedClaims } from "../verified-answer";
import { numbersMissingFrom } from "./numbers";
import { EXPERT_SYSTEM, EXPERT_TOOLS_NOTE } from "./prompts";
import { ExpertAnswer } from "./schemas";

export interface Material {
  slug: string;
  jurisdiction: string;
  nameHe: string;
  sourceUrl: string;
  checkedAt: string;
  /** всё, что модель видит про льготу и из чего допустимы цитаты */
  text: string;
}

/** Сравнение цитат без учёта огласовок, невидимых символов и знаков препинания (модель часто теряет скобки, точки с запятой, кавычки). */
export function norm(s: string): string {
  return s
    .replace(/[֑-ׇ]/g, "")
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Утверждения, чья цитата дословно есть в материалах, и снятые. Смысл проверяет проверяющий, здесь только механика. */
export function verifyClaims(claims: ExpertAnswer["claims"], materials: Material[]) {
  const corpus = new Map(materials.map((m) => [m.slug, norm(m.text)]));
  const all = norm(materials.map((m) => m.text).join("\n"));
  const kept: ExpertAnswer["claims"] = [];
  const dropped: ExpertAnswer["claims"] = [];
  for (const c of claims) {
    const q = norm(c.quoteHe);
    // цитата целиком, либо (если модель склеила несколько строк карточки) каждая её строка дословно есть в материалах
    const lines = c.quoteHe.split(/[\n;]/).map(norm).filter((l) => l.length >= 4);
    const ok = (corpus.get(c.slug)?.includes(q) || all.includes(q) || (lines.length > 1 && lines.every((l) => all.includes(l)))) && q.length >= 4;
    (ok ? kept : dropped).push(c);
  }
  return { kept, dropped };
}

/** Документ родителя как материал для цитат: поля и их дословные цитаты из самого документа. */
export function documentMaterial(doc: DocumentInput): Material {
  const lines = doc.fields.flatMap((f) => [`${f.fieldKey}: ${f.value}`, ...(f.quote ? [f.quote] : [])]);
  return { slug: "document", jurisdiction: "document", nameHe: "המסמך שהעליתם", sourceUrl: "", checkedAt: "", text: `[документ родителя${doc.kind ? `, тип: ${doc.kind}` : ""}]\n${lines.join("\n")}` };
}

export const NO_DATA_RU = "В базе нет данных, которые я могу подтвердить цитатой из источника. Лучше уточнить в Битуах Леуми или в муниципалитете.";

export function evidenceFromMaterials(materials: Material[]): Evidence[] {
  return materials.map((m) => ({
    slug: m.slug,
    jurisdiction: m.jurisdiction,
    facts: [...m.text.split("\n").map((l) => l.trim()).filter(Boolean), m.checkedAt ? `данные проверены: ${m.checkedAt}` : ""].filter(Boolean),
  }));
}

const DX_HE: Record<string, string> = {
  adhd: "הפרעת קשב וריכוז ADHD",
  autism: "אוטיזם",
  developmental_delay: "עיכוב התפתחותי",
  learning_disability: "לקות למידה",
  epilepsy: "אפילפסיה",
  cerebral_palsy: "שיתוק מוחין",
  down_syndrome: "תסמונת דאון",
  anxiety: "חרדה",
  ptsd: "פוסט-טראומה PTSD",
};

/** Запрос для поиска: вопрос плюс слова из профиля, чтобы «מה מגיע לי?» не искало вслепую. Модель видит исходный вопрос. */
export function searchQuery(question: string, profile: FamilyProfile): string {
  const f = profile.facts;
  const hints: string[] = [];
  for (const code of diagnosisCodes(f)) if (DX_HE[code]) hints.push(DX_HE[code]);
  if (typeof f.disability_percent === "number" && f.disability_percent > 0) hints.push("נכות", "קצבת ילד נכה", "ילד עם מוגבלות");
  if (f.needs_constant_supervision === true) hints.push("השגחה קבועה");
  if (f.studies_in_special_education === true) hints.push("חינוך מיוחד");
  return hints.length ? `${question} ${[...new Set(hints)].join(" ")}` : question;
}

/**
 * Эксперт на модели: поиск по базе, ответ только по материалам, у каждого утверждения дословная цитата.
 * Утверждения без цитаты снимаются; не осталось ни одного, ответ становится no_data. Ответ всегда origin=llm:
 * без одобрения проверяющего родителю он не показывается (agents/pipeline.ts).
 */
@Injectable()
export class LlmRightsExpert implements RightsExpertAgent {
  private readonly log = new Logger(LlmRightsExpert.name);

  constructor(
    @Inject(LLM) private readonly llm: LlmPort,
    @Inject(RETRIEVER) private readonly retriever: Retriever,
    private readonly knowledge: KnowledgeService,
  ) {}

  async answer(input: { question: string; profile: FamilyProfile; document?: DocumentInput; revision?: { previousAnswerRu: string; problems: string[] } }): Promise<ExpertOutput> {
    // агент с инструментами; если провайдер LLM их не поддерживает или цикл упал, работает прежний разовый поиск
    if (this.llm.toolLoop && this.llm.modelsFor("expert").length) {
      try {
        return await this.answerAgentic(input);
      } catch (e) {
        this.log.warn(`эксперт с инструментами не справился, разовый поиск: ${(e as Error).message}`);
      }
    }
    const hits = await this.retrieveForProfile(input.question, input.profile);
    const materials = await this.loadMaterials(hits);
    if (input.document) materials.unshift(documentMaterial(input.document));
    return this.run(input.question, input.profile, materials, input.revision);
  }

  /** Ищем по вопросу и отдельно по каждому диагнозу, затем склеиваем льготы без повторов. */
  private async retrieveForProfile(question: string, profile: FamilyProfile) {
    const codes = diagnosisCodes(profile.facts);
    const queries = [question, ...codes.map((code) => `${question} ${code}`)];
    const lists = await Promise.all(queries.map((query) => this.retriever.retrieve(query, { city: profile.residence, k: 5 })));
    const merged = fuseRanks(lists);
    return merged.slice(0, Math.min(10, 5 + Math.max(0, codes.length - 1)));
  }

  async loadMaterials(hits: Hit[]): Promise<Material[]> {
    const out: Material[] = [];
    for (const h of hits) {
      const b = await this.knowledge.getBySlug(h.slug);
      if (!b) continue;
      const want = new Set([h.anchor, ...(h.anchors ?? [])].filter((a): a is string => !!a && a !== "card"));
      // у большой льготы десятки страниц: сначала цитаты тех, что нашёл поиск, и ссылка на найденную страницу
      const refs = [...b.sources].sort((x, y) => Number(want.has(y.anchor)) - Number(want.has(x.anchor)));
      const quotes = [...new Set(refs.map((s) => s.quote))].join("\n").slice(0, 2500);
      const parts = [`[карточка]\n${buildMaterialCard(b.data, [...want])}`, `[цитаты из источника]\n${quotes}`];
      if (h.anchor && h.anchor !== "card") parts.push(`[фрагмент страницы]\n${h.content.slice(0, 2500)}`);
      out.push({ slug: b.slug, jurisdiction: b.jurisdiction, nameHe: b.nameHe, sourceUrl: refs[0]?.url ?? "", checkedAt: String(b.data.checkedAt ?? "").slice(0, 10), text: parts.join("\n\n") });
    }
    return out;
  }

  /**
   * Эксперт-агент: получает первый поиск по вопросу и профилю, дальше сам ищет и открывает разделы больших льгот.
   * Материалами для цитат считается только то, что вернули инструменты (seen): модель не может процитировать то, чего не видела.
   */
  async answerAgentic(input: { question: string; profile: FamilyProfile; document?: DocumentInput; revision?: { previousAnswerRu: string; problems: string[] } }): Promise<ExpertOutput> {
    const { profile } = input;
    const seen = new Map<string, Material>();
    const SHOW = 3200;
    const remember = (m: Material, shown: string) => {
      const cur = seen.get(m.slug);
      if (!cur) seen.set(m.slug, { ...m, text: shown });
      else if (!cur.text.includes(shown)) cur.text += `\n\n${shown}`;
    };
    const showHits = async (hits: Hit[]) => {
      const mats = await this.loadMaterials(hits);
      return mats
        .map((m) => {
          const shown = m.text.slice(0, SHOW);
          remember(m, shown);
          return `--- slug=${m.slug} | город/юрисдикция: ${m.jurisdiction} | ${m.nameHe} | источник: ${m.sourceUrl} | проверено: ${m.checkedAt}\n${shown}`;
        })
        .join("\n\n");
    };

    const docMaterial = input.document ? documentMaterial(input.document) : null;
    if (docMaterial) seen.set(docMaterial.slug, docMaterial);

    const tools = [
      {
        name: "search_benefits",
        description: "Поиск льгот по смыслу в базе знаний. Возвращает карточки льгот (иврит) с темами больших льгот.",
        schema: z.object({ query: z.string().min(2).describe("поисковый запрос, лучше на иврите, 2-8 слов") }),
        run: async (raw: unknown) => {
          const { query } = raw as { query: string };
          const hits = await this.retriever.retrieve(searchQuery(query, profile), { city: profile.residence, k: 4 });
          return (await showHits(hits)) || "ничего не найдено";
        },
      },
      {
        name: "open_section",
        description: "Открыть раздел большой льготы по теме (диагноз, комиссия, ставки) или всю карточку, если тема не указана.",
        schema: z.object({ slug: z.string(), topic: z.string().optional().describe("часть названия раздела из списка тем") }),
        run: async (raw: unknown) => {
          const { slug, topic } = raw as { slug: string; topic?: string };
          const b = await this.knowledge.getBySlug(slug);
          if (!b) return "такой льготы нет";
          const sections = splitSections(b.data);
          const t = (topic ?? "").trim().toLowerCase();
          const matched = t ? sections.filter((s) => `${s.title} ${[...s.anchors].join(" ")}`.toLowerCase().includes(t)) : [];
          const anchors = new Set(matched.flatMap((s) => [...s.anchors]));
          const refs = [...b.sources].filter((r) => !t || anchors.has(r.anchor));
          const quotes = [...new Set(refs.map((r) => r.quote))].join("\n").slice(0, 2500);
          const card = buildMaterialCard(b.data, [...anchors]).slice(0, 6000);
          const shown = `[карточка]\n${card}${quotes ? `\n\n[цитаты из источника]\n${quotes}` : ""}`;
          remember(
            { slug: b.slug, jurisdiction: b.jurisdiction, nameHe: b.nameHe, sourceUrl: refs[0]?.url ?? b.sources[0]?.url ?? "", checkedAt: String(b.data.checkedAt ?? "").slice(0, 10), text: shown },
            shown,
          );
          const note = t && !matched.length ? `раздела по теме «${topic}» нет; показана общая карточка.\n` : "";
          return `${note}темы: ${sections.map((s) => s.title).filter(Boolean).join(" | ")}\n\n${shown}`;
        },
      },
    ];

    const seedHits = await this.retriever.retrieve(searchQuery(input.question, profile), { city: profile.residence, k: 4 });
    const seed = await showHits(seedHits);
    const user = [
      `ВОПРОС: ${input.question}`,
      `ПРОФИЛЬ СЕМЬИ: ${JSON.stringify({ ...profile.facts, city: profile.residence ?? null })}`,
      docMaterial ? `ДОКУМЕНТ РОДИТЕЛЯ (slug=document):\n${docMaterial.text}` : "",
      `ПЕРВЫЙ ПОИСК (по вопросу и профилю):\n${seed || "ничего не найдено"}`,
      input.revision
        ? `ТВОЙ ПРЕДЫДУЩИЙ ОТВЕТ БЫЛ ОТКЛОНЁН ПРОВЕРЯЮЩИМ.\nПредыдущий ответ:\n${input.revision.previousAnswerRu}\nЗамечания:\n${input.revision.problems.map((p) => `- ${p}`).join("\n")}\nИсправь или убери каждое утверждение, к которому есть замечание; новых утверждений без цитат не добавляй.`
        : "",
    ].filter(Boolean).join("\n\n");

    const raw = await this.llm.toolLoop!({ agent: "expert", system: EXPERT_SYSTEM + EXPERT_TOOLS_NOTE, user, tools, finalTool: { name: "save_answer", schema: ExpertAnswer }, maxSteps: 6 });
    return this.finish(raw, [...seen.values()]);
  }

  async run(question: string, profile: FamilyProfile, materials: Material[], revision?: { previousAnswerRu: string; problems: string[] }): Promise<ExpertOutput> {
    const user = [
      `ВОПРОС: ${question}`,
      `ПРОФИЛЬ СЕМЬИ: ${JSON.stringify({ ...profile.facts, city: profile.residence ?? null })}`,
      `МАТЕРИАЛЫ (${materials.length}):`,
      ...materials.map((m, i) => `--- [${i + 1}] slug=${m.slug} | город/юрисдикция: ${m.jurisdiction} | ${m.nameHe} | источник: ${m.sourceUrl} | проверено: ${m.checkedAt}\n${m.text}`),
      revision
        ? `ТВОЙ ПРЕДЫДУЩИЙ ОТВЕТ БЫЛ ОТКЛОНЁН ПРОВЕРЯЮЩИМ.\nПредыдущий ответ:\n${revision.previousAnswerRu}\nЗамечания:\n${revision.problems.map((p) => `- ${p}`).join("\n")}\nПерепиши ответ: исправь или убери каждое утверждение, к которому есть замечание; не добавляй новых утверждений без цитат из материалов; не спорь с замечанием, если материалы его подтверждают, а сузь формулировку.`
        : "",
    ].filter(Boolean).join("\n\n");

    let raw: ExpertAnswer | undefined;
    for (let attempt = 0; !raw; attempt++) {
      try {
        const a = await this.llm.structured({ agent: "expert", system: EXPERT_SYSTEM, user, toolName: "save_answer", schema: ExpertAnswer });
        // ответ без единого утверждения с цитатой бесполезен: одна повторная попытка
        if ((a.status === "answered" || a.status === "needs_info") && a.claims.length === 0 && attempt < 1) continue;
        raw = a;
      } catch (e) {
        if (attempt >= 1) throw e;
      }
    }
    return this.finish(raw, materials);
  }

  /** Механика после ответа модели: цитаты без дословного совпадения снимаются, ответ без цитат становится no_data. */
  finish(raw: ExpertAnswer, materials: Material[]): ExpertOutput {
    const { kept } = verifyClaims(raw.claims, materials);
    const numbered = numberClaims(kept);
    const cited = materials.filter((m) => numbered.some((c) => c.slug === m.slug));
    const checkedAt = cited.map((m) => m.checkedAt).filter(Boolean).sort().at(-1);
    const draft: ExpertOutput = {
      status: raw.status,
      answerRu: raw.answerRu,
      missingInfo: raw.missingInfo,
      evidence: [],
      sources: sourcesForClaims(numbered, materials.map((m) => ({ slug: m.slug, url: m.sourceUrl }))),
      claims: numbered,
      origin: "llm",
      checkedAt,
    };
    if ((raw.status === "answered" || raw.status === "needs_info") && numbered.length === 0) {
      return { ...draft, status: "no_data", answerRu: NO_DATA_RU, sources: [], claims: [] };
    }
    if (raw.status !== "answered" && raw.status !== "needs_info") return draft;
    // проверяющему отдаются все материалы, а не только процитированные: он должен видеть и то, что эксперт мог упустить или исказить
    return { ...withVerifiedClaims(draft, numbered), evidence: evidenceFromMaterials(materials) };
  }
}

export { numbersMissingFrom };
