import { Inject, Injectable } from "@nestjs/common";
import { buildMaterialCard } from "../../knowledge/sections";
import { KnowledgeService } from "../../knowledge/knowledge.service";
import { diagnosisCodes } from "../../knowledge/fact-catalog";
import { fuseRanks, RETRIEVER, type Hit, type Retriever } from "../../knowledge/retriever";
import { LLM, type LlmPort } from "../../llm/llm.port";
import type { Evidence, ExpertOutput, FamilyProfile, RightsExpertAgent } from "../contracts";
import { sourcesForClaims, withVerifiedClaims } from "../verified-answer";
import { numbersMissingFrom } from "./numbers";
import { EXPERT_SYSTEM } from "./prompts";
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

export const NO_DATA_RU = "В базе нет данных, которые я могу подтвердить цитатой из источника. Лучше уточнить в Битуах Леуми или в муниципалитете.";

export function evidenceFromMaterials(materials: Material[]): Evidence[] {
  return materials.map((m) => ({
    slug: m.slug,
    jurisdiction: m.jurisdiction,
    facts: [...m.text.split("\n").map((l) => l.trim()).filter(Boolean), m.checkedAt ? `данные проверены: ${m.checkedAt}` : ""].filter(Boolean),
  }));
}

/**
 * Эксперт на модели: поиск по базе, ответ только по материалам, у каждого утверждения дословная цитата.
 * Утверждения без цитаты снимаются; не осталось ни одного, ответ становится no_data. Ответ всегда origin=llm:
 * без одобрения проверяющего родителю он не показывается (agents/pipeline.ts).
 */
@Injectable()
export class LlmRightsExpert implements RightsExpertAgent {
  constructor(
    @Inject(LLM) private readonly llm: LlmPort,
    @Inject(RETRIEVER) private readonly retriever: Retriever,
    private readonly knowledge: KnowledgeService,
  ) {}

  async answer(input: { question: string; profile: FamilyProfile; revision?: { previousAnswerRu: string; problems: string[] } }): Promise<ExpertOutput> {
    const hits = await this.retrieveForProfile(input.question, input.profile);
    const materials = await this.loadMaterials(hits);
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
    const { kept } = verifyClaims(raw.claims, materials);
    const cited = materials.filter((m) => kept.some((c) => c.slug === m.slug));
    const checkedAt = cited.map((m) => m.checkedAt).filter(Boolean).sort().at(-1);
    const draft: ExpertOutput = {
      status: raw.status,
      answerRu: raw.answerRu,
      missingInfo: raw.missingInfo,
      evidence: [],
      sources: sourcesForClaims(kept, materials.map((m) => ({ slug: m.slug, url: m.sourceUrl }))),
      claims: kept,
      origin: "llm",
      checkedAt,
    };
    if ((raw.status === "answered" || raw.status === "needs_info") && kept.length === 0) {
      return { ...draft, status: "no_data", answerRu: NO_DATA_RU, sources: [], claims: [] };
    }
    if (raw.status !== "answered" && raw.status !== "needs_info") return draft;
    // проверяющему отдаются все материалы, а не только процитированные: он должен видеть и то, что эксперт мог упустить или исказить
    return { ...withVerifiedClaims(draft, kept), evidence: evidenceFromMaterials(materials) };
  }
}

export { numbersMissingFrom };
