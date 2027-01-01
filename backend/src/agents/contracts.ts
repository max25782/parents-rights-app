import { z } from "zod";

/**
 * Контракты агентов. Агент подключается заменой провайдера под своим токеном (см. agents.module.ts);
 * всё остальное (состояние диалога, проверки, безопасное поведение) делает код оркестратора.
 */
export const AGENT_NAMES = ["router", "interviewer", "reader", "expert", "checker", "advocate"] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

/** Агент не подключён (нет модели или реализации). Оркестратор превращает это в безопасный ответ, не в падение. */
export class AgentNotConnectedError extends Error {
  constructor(public readonly agent: AgentName) {
    super(`агент «${agent}» не подключён`);
  }
}

export interface FamilyProfile {
  /** подтверждённые и названные факты (ключи каталога) */
  facts: Record<string, unknown>;
  residence?: string;
  childId: string | null;
}

// ---------- маршрутизатор ----------
/** clarify = родитель спрашивает про сам диалог, документ, смысл вопроса или слова, а не про конкретные права */
export type Intent = "interview" | "rights_question" | "appeal" | "smalltalk" | "out_of_scope" | "clarify";
export const ROUTER = Symbol("ROUTER");
export interface RouterAgent {
  /** true: роутер видит контекст диалога и сам отличает ответ на наш вопрос от встречного вопроса */
  readonly understandsContext?: boolean;
  route(input: { text: string; step: string; expecting: string[]; history?: { role: string; content: string }[] }): Promise<Intent>;
}

// ---------- интервьюер ----------
export const INTERVIEWER = Symbol("INTERVIEWER");
export interface InterviewerAgent {
  /** Достаёт факты из свободного текста родителя. Результат дальше фильтрует sanitizeFacts. */
  extract(input: { userText: string; expecting: string[]; facts: Record<string, unknown> }): Promise<{ facts: Record<string, unknown>; skipped: string[] }>;
  /** Формулирует вопрос про факт, который выбрал код. Что спрашивать, решает не агент. */
  ask(input: { fact: string; facts: Record<string, unknown>; lastUserText?: string }): Promise<string>;
  /** Отвечает своими словами на приветствие или пояснение (не про права): без сумм, сроков и обещаний. Нет метода = ответ шаблоном. */
  converse?(input: { userText: string; history: { role: string; content: string }[]; pendingFact?: string; facts: Record<string, unknown>; intent: Intent }): Promise<string>;
}

// ---------- читающий документы ----------
export const DOCUMENT_READER = Symbol("DOCUMENT_READER");
export const ReadField = z.object({
  fieldKey: z.string().min(1).max(60),
  value: z.string().min(1).max(500),
  page: z.number().int().positive().optional(),
  /** дословная цитата из документа, на которой основано значение */
  quote: z.string().max(500).optional(),
  /** совпало ли значение со вторым чтением (OCR); false = родителю на проверку в первую очередь */
  ocrMatch: z.boolean().optional(),
});
export const ReadResult = z.object({
  kind: z.enum(["medical", "refusal", "other"]),
  fields: z.array(ReadField).max(60),
});
export type ReadResult = z.infer<typeof ReadResult>;
export interface DocumentReaderAgent {
  read(input: { mime: string; bytes: Buffer }): Promise<ReadResult>;
}

// ---------- эксперт по правам ----------
export const RIGHTS_EXPERT = Symbol("RIGHTS_EXPERT");
export interface Evidence {
  slug: string;
  jurisdiction?: string;
  facts: string[];
  yearKnown?: boolean;
}
export interface ExpertOutput {
  status: "answered" | "needs_info" | "no_data" | "out_of_scope";
  answerRu: string;
  missingInfo: string[];
  /** на чём основан ответ: идёт проверяющему */
  evidence: Evidence[];
  sources: { slug: string; url: string; quote?: string }[];
  /** утверждения, из которых собран ответ модели; пусто у ответа, собранного кодом */
  claims?: { text: string; slug: string; quoteHe: string }[];
  /** deterministic = собран кодом из базы, проверяющий не нужен; llm = писала модель, без проверки родителю не показывается */
  origin: "deterministic" | "llm";
  /** когда проверены данные базы (для фразы «проверено: ...») */
  checkedAt?: string;
}
export interface RightsExpertAgent {
  answer(input: {
    question: string;
    profile: FamilyProfile;
    revision?: { previousAnswerRu: string; problems: string[] };
  }): Promise<ExpertOutput>;
}

// ---------- проверяющий ----------
export const CHECKER = Symbol("CHECKER");
export interface CheckProblem {
  claim: string;
  issue: string;
  explanation: string;
}
export interface CheckVerdict {
  verdict: "approve" | "needs_caveat" | "reject";
  issue: string;
  problems: CheckProblem[];
  caveatRu: string;
}
export interface CheckerAgent {
  check(input: { answerRu: string; evidence: Evidence[]; question?: string; profile?: FamilyProfile }): Promise<CheckVerdict>;
}

// ---------- адвокат (отказы и обжалования) ----------
export const ADVOCATE = Symbol("ADVOCATE");
export interface AdvocateOutput {
  /** текст черновика возражения (русский; для подачи переводится или оформляется отдельно) */
  draftRu: string;
  missingInfo: string[];
  evidence: Evidence[];
}
export interface AdvocateAgent {
  draft(input: {
    profile: FamilyProfile;
    benefitSlug?: string;
    /** поля, прочитанные из письма об отказе и подтверждённые родителем */
    refusalFields: { fieldKey: string; value: string }[];
    /** правила обжалования из базы знаний (data.appeal) */
    appealRules: Record<string, unknown>[];
    revision?: { previousDraftRu: string; problems: string[] };
  }): Promise<AdvocateOutput>;
}
