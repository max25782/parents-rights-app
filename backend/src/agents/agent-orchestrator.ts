import { Inject, Injectable, Logger } from "@nestjs/common";
import { ASKABLE, diagnosisCodes, mergeDiagnosisCodes, mergeDiagnoses, sanitizeFacts, withDiagnoses } from "../knowledge/fact-catalog";
import { canonicalDiagnosis } from "../documents/extraction-validation";
import { KnowledgeService } from "../knowledge/knowledge.service";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import {
  AgentNotConnectedError,
  CHECKER,
  INTERVIEWER,
  RIGHTS_EXPERT,
  ROUTER,
  TALKER,
  type CheckerAgent,
  type FamilyProfile,
  type InterviewerAgent,
  type Intent,
  type RightsExpertAgent,
  type RouterAgent,
  type TalkerAgent,
  type TalkerInput,
} from "./contracts";
import { citeAnswer, letterFieldsOnly, letterFigures } from "./cite-answer";
import { documentHeader } from "./document-header";
import { settlementBySlug } from "./defaults/settlements";
import { answerChecked, FAIL_CLOSED_RU, type CheckedAnswer } from "./pipeline";
import { detectLang, stripSlugs } from "./text-utils";
import { aggregateChildDocuments, documentsStillReading, interviewNeed, medicalDocumentMissingDiagnosis, mergeQuestionFacts, type ProfileDocument } from "../documents/child-document-profile";

export { stripSlugs };

export interface ReplyContext {
  ownerId: string;
  conversationId: string;
  childId: string | null;
  state: Record<string, unknown>;
  history: { role: "USER" | "ASSISTANT" | "SYSTEM"; content: string }[];
  userText: string;
}

/** Подсказка интерфейсу, что делать дальше. Сообщение остаётся обычным текстом. */
export type UiAction = { type: "upload_document" | "open_appeals" | "open_rights" | "choose_child" };

export interface ReplyResult {
  text: string;
  /** обновлённое состояние интервью (шаг и собранные факты, без текста документов) */
  state?: Record<string, unknown>;
  actions?: UiAction[];
}

export type AgentEvent = { type: "status"; text: string };

export type InterviewState = {
  step: "interview" | "rights" | "appeal";
  facts: Record<string, unknown>;
  /** какие факты мы только что спросили (на них отвечает следующее сообщение) */
  expecting: string[];
  /** сколько раз спросили каждый факт */
  asked: Record<string, number>;
  /** родитель сказал «не знаю» */
  skipped: string[];
  /** разговор открыт фразой «זוכר: …»; первое сообщение родителя: подтверждение или поправка */
  confirmingProfile?: boolean;
  /** предложили внести в профиль поля из загруженного документа; ждём «да» или «нет» */
  confirmingDoc?: { documentId: string; fieldIds: string[] };
  /** документы, по которым предложение уже делали */
  docOffered?: string[];
  /** имя только из фразы про ребёнка; город сюда не попадает */
  childName?: string;
  /** отдельные поля диалога: имя, возраст, город, процент, диагноз */
  slots?: {
    child_name?: string;
    child_age?: number;
    city?: string;
    disability_percent?: number;
    diagnosis?: string;
  };
};

const EMPTY: InterviewState = { step: "interview", facts: {}, expecting: [], asked: {}, skipped: [] };

function cloneInterviewState(raw: Partial<InterviewState> | Record<string, unknown> | null | undefined): InterviewState {
  const src = (raw ?? {}) as Partial<InterviewState>;
  return {
    ...EMPTY,
    ...src,
    facts: { ...(src.facts ?? {}) },
    expecting: [...(src.expecting ?? [])],
    asked: { ...(src.asked ?? {}) },
    skipped: [...(src.skipped ?? [])],
    docOffered: src.docOffered ? [...src.docOffered] : undefined,
  };
}

/** Факты, которые считаются по документам и профилю ребёнка, а не спрашиваются. */
const DERIVED = new Set(["child_age_months", "child_age_days"]);

/** Базовые вопросы, если в базе знаний критерии права не заполнены. */
const CORE_FACTS = ["child_age_years", "diagnosis", "disability_percent", "residence"];

/** Спрашиваем последним, если у ребёнка есть процент инвалидности: от ответа зависит, что показывать (תעודת נכה, ילד נכה). */
const ALLOWANCE_FACT = "receives_disabled_child_allowance";


const CONFIRM_YES = /^(?:כן|נכון|הכול נכון|הכל נכון|בסדר|מאשר|מאשרת|да|верно|всё верно|все верно|правильно|ок|ok|yes)[.!\s]*$/iu;
const DOC_QUESTION = /^(?:מה (?:אומר|כתוב|זה|זה אומר|המשמעות)|מה כתוב כאן|что (?:там|это|написано|здесь|в документе)|что (?:это )?значит|о чём (?:он|документ))[\s?!.]*$/iu;
const DOC_ANALYSIS_QUESTION = "Объясни родителю, что решено в загруженном документе: на какой срок, какие суммы и даты, какой документ нужен для продления, какие сроки обжалования указаны в письме. Говори только то, что есть в документе. В конце одним предложением скажи, что ещё положено при таком решении.";
const DOC_KEYS = ["disability_percent", "diagnosis"];
const isRu = (t: string) => /[\u0400-\u04FF]/.test(t);
const CONFIRM_NO = /^(?:לא|לא נכון|нет|неверно|не так|no)[.!\s]*$/iu;
const DIAGNOSIS_HE: Record<string, string> = {
  adhd: "הפרעת קשב וריכוז",
  autism: "אוטיזם",
  developmental_delay: "עיכוב התפתחותי",
  learning_disability: "לקות למידה",
  epilepsy: "אפילפסיה",
  cerebral_palsy: "שיתוק מוחין",
  down_syndrome: "תסמונת דאון",
  anxiety: "חרדה",
  ptsd: "פוסט-טראומה",
};
const cityHe = (slug: string) => settlementBySlug(slug)?.he;

export const FOOTER = (date: string) => `\n\nנתוני המאגר נבדקו: ${date}. זו הנחיה ולא התחייבות: ההחלטה היא של הגוף שנותן את ההטבה.`;

/**
 * Оркестратор: обычный код-автомат, а не «главный агент». Он решает, что спросить, когда отвечать из базы
 * и что можно показывать родителю. Агенты (роутер, интервьюер, эксперт, проверяющий) только выполняют узкие задачи
 * по контрактам из contracts.ts, поэтому подключаются и заменяются по одному.
 *
 * Правила безопасности, которые держит код:
 *  - факты от агентов проходят sanitizeFacts (только каталог, границы значений);
 *  - ответы про права: либо собраны кодом из базы, либо прошли проверяющего; иначе «не могу подтвердить»;
 *  - упавший или не подключённый агент не ломает диалог: есть запасной ответ.
 */
@Injectable()
export class AgentOrchestrator {
  private readonly log = new Logger(AgentOrchestrator.name);

  constructor(
    private readonly db: RdsPrismaService,
    private readonly knowledge: KnowledgeService,
    @Inject(ROUTER) private readonly router: RouterAgent,
    @Inject(INTERVIEWER) private readonly interviewer: InterviewerAgent,
    @Inject(RIGHTS_EXPERT) private readonly expert: RightsExpertAgent,
    @Inject(CHECKER) private readonly checker: CheckerAgent,
    @Inject(TALKER) private readonly talker: TalkerAgent,
  ) {}

  async reply(ctx: ReplyContext, emit: (e: AgentEvent) => void = () => {}): Promise<ReplyResult> {
    const state = cloneInterviewState(ctx.state);
    const profile = await this.loadProfile(ctx.childId, state);
    this.syncSlots(state, profile.facts);

    if (state.confirmingDoc) {
      const handled = await this.confirmDocOffer(ctx, state, profile, emit);
      if (handled) return handled;
    }

    if (DOC_QUESTION.test(ctx.userText.trim())) {
      const explained = await this.explainDocument(ctx, state, profile);
      if (explained) return explained;
    }

    if (/^(אין עוד|אין לי מסמכים כרגע|документов больше нет|документов пока нет)[.!\s]*$/iu.test(ctx.userText.trim())) {
      state.confirmingProfile = false;
      const gate = await this.documentQuestionGate(ctx.childId, detectLang(ctx.userText, ctx.history) === "ru");
      if (gate) {
        if (gate.expectDiagnosis) {
          state.expecting = ["diagnosis"];
          state.asked.diagnosis = (state.asked.diagnosis ?? 0) + 1;
        }
        return { text: gate.text, state, actions: gate.expectDiagnosis ? [{ type: "upload_document" }] : undefined };
      }
      const merged: FamilyProfile = { ...profile, facts: { ...profile.facts, ...state.facts }, residence: this.residenceOf({ ...profile.facts, ...state.facts }) };
      const next = await this.pickNext(merged, state);
      if (!next) {
        emit({ type: "status", text: "Собираю, что положено по базе…" });
        const r = await this.rights(ctx, { ...state, expecting: [] }, merged, "", "מה מגיע לי?");
        return { ...r, state: { ...(r.state ?? state), step: "rights", expecting: [], confirmingProfile: false } };
      }
      return this.nextStep(ctx, state, profile, emit, "");
    }

    if (state.confirmingProfile) {
      const handled = await this.confirmProfile(ctx, state, profile, emit);
      if (handled) return handled;
    }

    let intent: Intent = "interview";
    try {
      intent = await this.router.route({ text: ctx.userText, step: state.step, expecting: state.expecting, history: ctx.history });
    } catch (e) {
      this.log.warn(`роутер недоступен, идём по интервью: ${(e as Error).message}`);
    }
    // ответ на наш вопрос важнее догадок роутера, кроме явных тем отказа и медицины
    // правила не отличают ответ от вопроса, поэтому пока ждём ответ, всё считаем ответом; модельный роутер видит контекст сам
    if (state.expecting.length && !this.router.understandsContext && (intent === "smalltalk" || intent === "rights_question")) intent = "interview";

    switch (intent) {
      case "smalltalk":
      case "clarify":
        return this.sideTalk(ctx, state, profile, intent);
      case "out_of_scope":
        return { text: "זו שאלה רפואית, ואני לא רופא. עדיף לדבר על זה עם הרופא המטפל. אני יכול להסביר על קצבאות, הטבות ואופן ההגשה.", state };
      case "appeal":
        return {
          text: "אם קיבלתם סירוב, אפשר לערער, והמועדים נספרים מתאריך המכתב. העלו את מכתב הסירוב: אקרא את הנימוקים, אמצא את כללי הערעור ואכין טיוטה.",
          state: { ...state, step: "appeal" },
          actions: [{ type: "open_appeals" }, { type: "upload_document" }],
        };
      case "rights_question":
        emit({ type: "status", text: "Смотрю, что положено по базе…" });
        return this.withReask(state, await this.rights(ctx, state, profile));
      default:
        return this.interview(ctx, state, profile, emit);
    }
  }

  // ---------- разговор вне интервью ----------
  /** Приветствие, пояснение («зачем вы это спрашиваете», «что за документ»): отвечает агент своими словами, потом возвращаемся к вопросу. */
  private async sideTalk(ctx: ReplyContext, state: InterviewState, profile: FamilyProfile, intent: Intent): Promise<ReplyResult> {
    let side: string | null = null;
    if (this.interviewer.converse) {
      try {
        side = await this.interviewer.converse({ userText: ctx.userText, history: ctx.history.slice(-6), pendingFact: state.expecting[0], facts: this.askFacts(state), intent });
      } catch (e) {
        this.log.warn(`собеседник недоступен: ${(e as Error).message}`);
      }
    }
    if (!side) {
      side =
        intent === "smalltalk"
          ? "שלום! אני עוזר להבין אילו קצבאות וזכויות יכולות להיות למשפחה של ילד עם צרכים מיוחדים. נתחיל בכמה שאלות?"
          : isRu(ctx.userText)
            ? "Не уверен, что понял вопрос. Можно сформулировать короче?"
            : "לא בטוח שהבנתי את השאלה. אפשר לנסח אותה בקצרה?";
    }
    const fact = state.expecting[0] ?? (await this.pickNext({ ...profile, facts: { ...profile.facts, ...state.facts } }, state));
    if (!fact) return { text: side, state };
    const next: InterviewState = { ...state, expecting: [fact], asked: { ...state.asked, [fact]: state.expecting[0] ? (state.asked[fact] ?? 0) : (state.asked[fact] ?? 0) + 1 } };
    let question: string;
    try {
      question = await this.askQuestion(fact, state, ctx.userText);
    } catch {
      question = "ספרו בבקשה עוד על הילד.";
    }
    return { text: `${side}\n\n${question}`, state: next, actions: fact === "diagnosis" ? [{ type: "upload_document" }] : undefined };
  }

  /** После ответа про права посреди интервью возвращаем разговор к невыясненному вопросу. */
  private async withReask(state: InterviewState, r: ReplyResult): Promise<ReplyResult> {
    const fact = state.expecting[0];
    if (!fact) return r;
    try {
      const q = await this.askQuestion(fact, state);
      return { ...r, text: `${r.text}\n\n${q}` };
    } catch {
      return r;
    }
  }

  // ---------- интервью ----------
  private async interview(ctx: ReplyContext, state: InterviewState, profile: FamilyProfile, emit: (e: AgentEvent) => void): Promise<ReplyResult> {
    let extracted: { facts: Record<string, unknown>; skipped: string[]; childName?: string } = { facts: {}, skipped: [] };
    try {
      extracted = await this.interviewer.extract({ userText: ctx.userText, expecting: state.expecting, facts: state.facts });
    } catch (e) {
      this.log.warn(`интервьюер не смог разобрать ответ: ${(e as Error).message}`);
    }
    const clean = mergeDiagnoses(state.facts, sanitizeFacts(extracted.facts));
    if (extracted.childName) state.childName = extracted.childName;
    const gotAny = Object.keys(clean).length > 0 || extracted.skipped.length > 0 || Boolean(extracted.childName);
    Object.assign(state.facts, clean);
    state.skipped = [...new Set([...state.skipped, ...extracted.skipped.filter((k) => ASKABLE.includes(k))])];
    if (ctx.childId && Object.keys(clean).length) await this.saveChildFacts(ctx.childId, clean);
    this.syncSlots(state, { ...profile.facts, ...state.facts });

    return this.nextStep(ctx, state, profile, emit, gotAny || !ctx.history.length ? "" : "לא הבנתי את התשובה. ");
  }

  /** Следующий вопрос по критериям базы или, когда спрашивать больше нечего, ответ про права. */
  private async nextStep(ctx: ReplyContext, state: InterviewState, profile: FamilyProfile, emit: (e: AgentEvent) => void, prefix: string): Promise<ReplyResult> {
    const merged: FamilyProfile = { ...profile, facts: { ...profile.facts, ...state.facts }, residence: this.residenceOf({ ...profile.facts, ...state.facts }) };
    const offer = merged.facts.disability_percent_conflict === true ? null : await this.docOffer(ctx.childId, state, merged.facts, isRu(ctx.userText));
    if (offer) {
      const offered = { ...state, confirmingDoc: offer.confirming, docOffered: [...(state.docOffered ?? []), offer.confirming.documentId] };
      this.syncSlots(offered, merged.facts);
      return { text: prefix + offer.text, state: offered };
    }
    const next = await this.pickNext(merged, state);

    if (!next) {
      emit({ type: "status", text: "Собираю, что положено по базе…" });
      const r = await this.rights(ctx, { ...state, expecting: [] }, merged, "", "מה מגיע לי?", true);
      const rightsState: InterviewState = { ...state, ...(r.state as Partial<InterviewState>), step: "rights", expecting: [] };
      this.syncSlots(rightsState, merged.facts);
      return { ...r, state: rightsState };
    }

    if (next === "diagnosis") {
      const gate = await this.documentQuestionGate(ctx.childId, isRu(ctx.userText) || detectLang(ctx.userText, ctx.history) === "ru");
      if (gate) {
        if (gate.expectDiagnosis) {
          state.expecting = ["diagnosis"];
          state.asked.diagnosis = (state.asked.diagnosis ?? 0) + 1;
        }
        return { text: prefix + gate.text, state, actions: gate.expectDiagnosis ? [{ type: "upload_document" }] : undefined };
      }
    }

    state.asked[next] = (state.asked[next] ?? 0) + 1;
    state.expecting = [next];
    let question: string;
    try {
      question = merged.facts.disability_percent_conflict === true && next === "disability_percent"
        ? "במסמכים מופיעים אחוזי נכות שונים. איזה אחוז נכון?"
        : await this.askQuestion(next, state, ctx.userText);
    } catch {
      question = "ספרו בבקשה עוד על הילד.";
    }
    this.syncSlots(state, merged.facts);
    return { text: prefix + question, state, actions: next === "diagnosis" ? [{ type: "upload_document" }] : undefined };
  }

  // ---------- рассказчик: единственный голос ----------
  /** Справка эксперта -> слова для родителя. Собранное кодом из базы (deterministic) уже готовый текст и идёт как есть. */
  private async speak(_ctx: ReplyContext, _profile: FamilyProfile, res: CheckedAnswer): Promise<string> {
    // LLM-ответ уже собран из проверенных claims. Рассказчик его не переписывает.
    return res.text;
  }

  /** Озвучка через рассказчика. Нет рассказчика: справка как есть. Рассказчик не прошёл проверку кодом: безопасная фраза, а не сырой текст. */
  private async say(ctx: ReplyContext, input: Omit<TalkerInput, "lang" | "question" | "history">, fallback: string): Promise<string> {
    try {
      return await this.talker.speak({ ...input, lang: detectLang(ctx.userText, ctx.history), question: ctx.userText, history: ctx.history.slice(-4) });
    } catch (e) {
      if (e instanceof AgentNotConnectedError) return fallback;
      this.log.warn(`рассказчик не справился: ${(e as Error).message}`);
      return input.status === "answered" || input.status === "needs_info" ? FAIL_CLOSED_RU : fallback;
    }
  }

  // ---------- документы в разговоре ----------
  async latestDocument(childId: string | null) {
    if (!childId) return null;
    return this.db.document.findFirst({ where: { childId, status: { in: ["NEEDS_REVIEW", "READY"] } }, orderBy: { uploadedAt: "desc" }, include: { fields: true } });
  }

  /** Поля загруженного документа, которых нет в профиле: предлагаем внести одной строкой. Ничего не пишем, пока родитель не ответил «да». */
  private async docOffer(childId: string | null, state: InterviewState, facts: Record<string, unknown>, ru: boolean, force = false) {
    const doc = await this.latestDocument(childId);
    if (!doc || (!force && state.docOffered?.includes(doc.id))) return null;
    const stored = childId ? await this.db.child.findUnique({ where: { id: childId }, include: { diagnoses: { where: { confirmedByParent: true } } } }) : null;
    const confirmedFacts = stored ? sanitizeFacts(stored.facts as Record<string, unknown>) : {};
    const confirmedDiagnoses = stored ? mergeDiagnosisCodes(stored.diagnoses.map((row) => row.code), diagnosisCodes(confirmedFacts)) : [];
    const items: { id: string; part: string }[] = [];
    for (const f of doc.fields) {
      if (f.parentConfirmed || !DOC_KEYS.includes(f.fieldKey)) continue;
      const raw = f.fieldKey === "disability_percent" ? Number(f.value) : f.value;
      const clean = sanitizeFacts({ [f.fieldKey]: raw })[f.fieldKey];
      if (clean === undefined) continue;
      if (f.fieldKey === "disability_percent" && confirmedFacts.disability_percent === clean) continue;
      if (f.fieldKey === "diagnosis") {
        const code = canonicalDiagnosis(String(clean)) ?? String(clean);
        if (confirmedDiagnoses.includes(code)) continue;
      } else if (f.fieldKey !== "disability_percent" && clean === confirmedFacts[f.fieldKey]) continue;
      if (f.fieldKey === "disability_percent") items.push({ id: f.id, part: ru ? `инвалидность ${clean}%` : `נכות ${clean}%` });
      else {
        const label = DIAGNOSIS_HE[String(clean)] ?? String(clean);
        items.push({ id: f.id, part: ru ? `диагноз: ${label}` : `אבחנה: ${label}` });
      }
    }
    if (!items.length) return null;
    const list = items.map((i) => i.part).join(", ");
    const text = ru ? `Из документа: ${list}. Внести в профиль?` : `מהמסמך שהעליתם: ${list}. לעדכן בפרופיל?`;
    return { text, confirming: { documentId: doc.id, fieldIds: items.map((i) => i.id) } };
  }

  /** Документ глазами эксперта: читатель только достал поля, эксперт анализирует их вместе с базой знаний, рассказчик озвучивает. */
  private async describeDocument(ctx: ReplyContext, merged: FamilyProfile, doc: NonNullable<Awaited<ReturnType<AgentOrchestrator["latestDocument"]>>>, childName?: string): Promise<string | null> {
    const lang = detectLang(ctx.userText, ctx.history);
    const name = childName || (await this.childNickname(ctx.childId));
    let body: string | null = null;
    let sourceUrls: string[] = [];
    if (doc.fields.length) {
      try {
        const document = { kind: doc.kind, fields: doc.fields.map((f) => ({ fieldKey: f.fieldKey, value: f.value, quote: f.quote })) };
        const res = await answerChecked(this.expert, this.checker, { question: DOC_ANALYSIS_QUESTION, profile: merged, document });
        sourceUrls = (res.output?.sources ?? []).map((source) => source.url).filter(Boolean);
        if (res.status === "fail_closed") body = letterFieldsOnly(doc.fields, lang);
        else if (res.status === "answered" || res.status === "needs_info") body = res.text;
      } catch (e) {
        this.log.warn(`анализ документа экспертом не удался: ${(e as Error).message}`);
      }
    }
    // проверка не удалась: только поля письма, без свободного пересказа модели
    if (!body) body = letterFieldsOnly(doc.fields, lang);
    if (!body) return null;
    const cited = citeAnswer({ text: body, lang, sourceUrls, letterFigures: letterFigures(doc.fields) });
    if (!cited) return letterFieldsOnly(doc.fields, lang);
    const header = documentHeader({ lang, kind: doc.kind, childName: name, fields: doc.fields });
    return cited.startsWith(header) ? cited : `${header}\n${cited}`;
  }

  /** Бот сам заговорил после загрузки документа (вызывает фронтенд, когда документ прочитан). null: уже говорили или нечего сказать. */
  async announceDocument(ctx: ReplyContext, documentId: string): Promise<ReplyResult | null> {
    const doc = await this.db.document.findFirst({ where: { id: documentId, ownerId: ctx.ownerId, status: { in: ["NEEDS_REVIEW", "READY"] } }, include: { fields: true } });
    if (!doc || doc.childId !== ctx.childId) return null;
    const state = cloneInterviewState(ctx.state);
    if (state.docOffered?.includes(doc.id)) return null;
    const profile = await this.loadProfile(ctx.childId, state);
    const merged: FamilyProfile = { ...profile, facts: { ...profile.facts, ...state.facts } };
    const text = await this.describeDocument(ctx, merged, doc, state.childName);
    if (!text) return null;
    const offer = await this.docOffer(ctx.childId, state, merged.facts, detectLang(ctx.userText, ctx.history) === "ru");
    const docOffered = [...(state.docOffered ?? []), doc.id];
    if (offer) return { text: `${text}\n\n${offer.text}`, state: { ...state, confirmingDoc: offer.confirming, docOffered } };
    return { text, state: { ...state, docOffered } };
  }

  /** «Что там написано?» после загрузки документа: отвечаем разбором эксперта, а не шаблоном. */
  private async explainDocument(ctx: ReplyContext, state: InterviewState, profile: FamilyProfile): Promise<ReplyResult | null> {
    const doc = await this.latestDocument(ctx.childId);
    if (!doc) return null;
    const merged: FamilyProfile = { ...profile, facts: { ...profile.facts, ...state.facts } };
    const text = await this.describeDocument(ctx, merged, doc, state.childName);
    if (!text) return null;
    // родитель сам спросил про документ: предложение внести поля повторяем, даже если уже делали его раньше
    const offer = await this.docOffer(ctx.childId, state, merged.facts, isRu(ctx.userText), true);
    if (offer) return { text: `${text}\n\n${offer.text}`, state: { ...state, confirmingDoc: offer.confirming, docOffered: [...new Set([...(state.docOffered ?? []), doc.id])] } };
    // вопрос интервью, на который документ уже отвечает (диагноз, процент), не повторяем
    const pending = state.expecting[0];
    if (pending && doc.fields.some((f) => f.fieldKey === pending)) return { text, state };
    return this.withReask(state, { text, state });
  }

  /** Ответ на «внести в профиль?»: «да» записывает поля документа, «нет» оставляет как есть. null: сообщение не про это, идём обычным путём. */
  private async confirmDocOffer(ctx: ReplyContext, state: InterviewState, profile: FamilyProfile, emit: (e: AgentEvent) => void): Promise<ReplyResult | null> {
    const c = state.confirmingDoc;
    if (!c) return null;
    const t = ctx.userText.trim();
    const yes = CONFIRM_YES.test(t);
    const no = CONFIRM_NO.test(t);
    if (!yes && !no) {
      state.confirmingDoc = undefined;
      return null;
    }
    state.confirmingDoc = undefined;
    const ru = isRu(t);
    if (no) return this.nextStep(ctx, state, profile, emit, ru ? "Хорошо, не вношу. " : "בסדר, לא עדכנתי. ");

    const fields = await this.db.extractedField.findMany({ where: { id: { in: c.fieldIds }, document: { ownerId: ctx.ownerId } } });
    const raw: Record<string, unknown> = {};
    const diagnosisCodesFromDoc: string[] = [];
    for (const f of fields) {
      if (f.fieldKey === "diagnosis") {
        const code = canonicalDiagnosis(f.value);
        if (code) diagnosisCodesFromDoc.push(code);
        continue;
      }
      raw[f.fieldKey] = f.fieldKey === "disability_percent" ? Number(f.value) : f.value;
    }
    const clean = withDiagnoses(sanitizeFacts(raw), mergeDiagnosisCodes(diagnosisCodes(state.facts), diagnosisCodesFromDoc));
    Object.assign(state.facts, clean);
    if (ctx.childId && Object.keys(clean).length) await this.saveChildFacts(ctx.childId, clean);
    if (fields.length) await this.db.extractedField.updateMany({ where: { id: { in: fields.map((f) => f.id) } }, data: { parentConfirmed: true } });
    if (ctx.childId) {
      for (const code of diagnosisCodesFromDoc) {
        if (!(await this.db.diagnosis.findFirst({ where: { childId: ctx.childId, code } }))) {
          const source = fields.find((field) => field.fieldKey === "diagnosis" && canonicalDiagnosis(field.value) === code);
          await this.db.diagnosis.create({ data: { childId: ctx.childId, code, sourceDocumentId: source?.documentId ?? c.documentId, confirmedByParent: true } });
        }
      }
    }
    const left = await this.db.extractedField.count({ where: { documentId: c.documentId, parentConfirmed: false } });
    if (left === 0) await this.db.document.update({ where: { id: c.documentId }, data: { status: "READY" } });
    return this.nextStep(ctx, state, profile, emit, ru ? "Обновил из документа. " : "עדכנתי מהמסמך. ");
  }

  // ---------- память профиля: что уже известно о ребёнке ----------
  /** Первая фраза нового разговора: что мы уже знаем. Собирает код, модель не нужна. null: ребёнка нет или нечего сказать. */
  async openingLine(childId: string | null): Promise<{ text: string; state: InterviewState } | null> {
    if (!childId) return null;
    const child = await this.db.child.findUnique({ where: { id: childId }, include: { diagnoses: { where: { confirmedByParent: true }, orderBy: { createdAt: "asc" } } } });
    if (!child) return null;
    const facts = sanitizeFacts(child.facts as Record<string, unknown>);
    const days = Math.floor((Date.now() - child.birthDate.getTime()) / 86_400_000);
    const parts = [child.nickname, `גיל ${Math.floor(days / 365.25)}`];
    if (typeof facts.disability_percent === "number") parts.push(`נכות ${facts.disability_percent}%`);
    for (const dx of mergeDiagnosisCodes(child.diagnoses.map((d) => d.code), diagnosisCodes(facts))) {
      if (DIAGNOSIS_HE[dx]) parts.push(DIAGNOSIS_HE[dx]);
    }
    if (facts.needs_constant_supervision === true) parts.push("נדרשת השגחה קבועה");
    else if (facts.needs_constant_supervision === false) parts.push("ללא השגחה קבועה");
    if (facts.studies_in_special_education === true) parts.push("חינוך מיוחד");
    else if (facts.studies_in_special_education === false) parts.push("כיתה רגילה");
    const city = typeof facts.residence === "string" ? cityHe(facts.residence) : undefined; // города вне справочника не озвучиваем
    if (city) parts.push(city);
    if (parts.length === 2) return null; // только имя и возраст: напоминать нечего, в том числе после «стереть и забыть»
    return { text: `זוכר: ${parts.join(", ")}. הכול נכון?`, state: { ...EMPTY, asked: {}, skipped: [], facts: {}, expecting: [], confirmingProfile: true } };
  }

  /** Первое сообщение после «זוכר: …»: «да» идём дальше, новое значение сохраняем, «нет» спрашиваем, что менять. null: это не про фразу, разговор идёт обычным путём. */
  private async confirmProfile(ctx: ReplyContext, state: InterviewState, profile: FamilyProfile, emit: (e: AgentEvent) => void): Promise<ReplyResult | null> {
    const t = ctx.userText.trim();
    if (CONFIRM_YES.test(t)) {
      state.confirmingProfile = false;
      return this.nextStep(ctx, state, profile, emit, "");
    }
    if (CONFIRM_NO.test(t)) return { text: "מה לשנות? אפשר לכתוב, למשל: 40% או כיתה רגילה.", state };

    let extracted: { facts: Record<string, unknown>; skipped: string[]; childName?: string } = { facts: {}, skipped: [] };
    try {
      extracted = await this.interviewer.extract({ userText: t, expecting: /%/.test(t) ? ["disability_percent"] : [], facts: state.facts });
    } catch (e) {
      this.log.warn(`поправку к профилю не разобрать: ${(e as Error).message}`);
    }
    const clean = mergeDiagnoses({ ...profile.facts, ...state.facts }, sanitizeFacts(extracted.facts));
    if (!Object.keys(clean).length) return null;
    state.confirmingProfile = false;
    Object.assign(state.facts, clean);
    if (ctx.childId) await this.saveChildFacts(ctx.childId, clean);
    return this.nextStep(ctx, state, profile, emit, "עדכנתי. ");
  }

  /** Что спросить дальше: решает код по критериям из базы знаний, а не агент. */
  private async pickNext(profile: FamilyProfile, state: InterviewState): Promise<string | null> {
    const keys = await this.knowledge.nextQuestions(profile.facts, profile.residence);
    if (profile.facts.disability_percent_conflict === true && profile.facts.disability_percent === undefined && (state.asked.disability_percent ?? 0) < 2) {
      return "disability_percent";
    }
    const open = (k: string) => ASKABLE.includes(k) && !DERIVED.has(k) && profile.facts[k] === undefined && state.facts[k] === undefined && !(k === "diagnosis" && Array.isArray(profile.facts.diagnoses) && profile.facts.diagnoses.length > 0) && !state.skipped.includes(k) && (state.asked[k] ?? 0) < 2;
    const byKb = keys.find(open);
    if (byKb) return byKb;
    // у льгот в базе ещё нет критериев: задаём базовые вопросы, чтобы эксперту было от чего искать
    if (keys.length === 0 && !(await this.knowledge.hasCriteria())) {
      const core = CORE_FACTS.find(open);
      if (core) return core;
    }
    const pct = profile.facts.disability_percent;
    if (typeof pct === "number" && pct > 0 && open(ALLOWANCE_FACT)) return ALLOWANCE_FACT;
    return null;
  }

  // ---------- права ----------
  private async rights(ctx: ReplyContext, state: InterviewState, profile: FamilyProfile, lead = "", question = ctx.userText, afterInterview = false): Promise<ReplyResult> {
    const merged: FamilyProfile = { ...profile, facts: { ...profile.facts, ...state.facts }, residence: this.residenceOf({ ...profile.facts, ...state.facts }) };
    let res;
    try {
      res = await answerChecked(this.expert, this.checker, { question, profile: merged });
    } catch (e) {
      this.log.error(`эксперт упал: ${(e as Error).message}`);
      return { text: "לא הצלחתי לענות עכשיו. נסו שוב עוד מעט, או בדקו בביטוח הלאומי.", state };
    }
    // о ребёнке ещё ничего не известно: «в базе нет льгот» было бы неправдой, сначала узнаём главное
    const knowsNothing = !CORE_FACTS.some((k) => merged.facts[k] !== undefined);
    if (!lead && !afterInterview && knowsNothing && res.output?.origin === "deterministic" && (res.status === "no_data" || res.status === "needs_info")) {
      return this.sideTalk(ctx, state, profile, "clarify");
    }
    const date = res.output?.checkedAt ?? new Date().toISOString().slice(0, 10);
    const noLocal = merged.residence?.startsWith("other:") ? "\n\nלעיר שלכם עדיין אין הטבות מקומיות במאגר, ולכן למעלה רק הטבות ארציות." : "";
    const spoken = res.status === "fail_closed" ? res.text : await this.speak(ctx, merged, res);
    const cited = res.status === "fail_closed" ? spoken : citeAnswer({ text: spoken, lang: detectLang(ctx.userText, ctx.history), sourceUrls: (res.output?.sources ?? []).map((source) => source.url), letterFigures: [] });
    const text = res.status === "fail_closed" ? res.text : stripSlugs(lead + cited) + noLocal + FOOTER(date);
    const rightsState = { ...state, step: "rights" as const };
    this.syncSlots(rightsState, merged.facts);
    return { text, state: rightsState, actions: [{ type: "open_rights" }] };
  }

  // ---------- профиль ----------
  private residenceOf(facts: Record<string, unknown>): string | undefined {
    const r = facts.residence;
    return typeof r === "string" && r && !r.startsWith("other:") ? r : undefined;
  }

  /** Факты из карточки ребёнка + возраст по дате рождения + подтверждённые диагнозы + то, что сказано в этом диалоге. */
  async loadProfile(childId: string | null, state: Pick<InterviewState, "facts">): Promise<FamilyProfile> {
    const facts: Record<string, unknown> = {};
    let storedCodes: string[] = [];
    if (childId) {
      const child = await this.db.child.findUnique({ where: { id: childId }, include: { diagnoses: { where: { confirmedByParent: true }, orderBy: { createdAt: "asc" } } } });
      if (child) {
        Object.assign(facts, sanitizeFacts(child.facts as Record<string, unknown>));
        const days = Math.floor((Date.now() - child.birthDate.getTime()) / 86_400_000);
        facts.child_age_days = days;
        facts.child_age_months = Math.floor(days / 30.4375);
        facts.child_age_years = Math.floor(days / 365.25);
        storedCodes = mergeDiagnosisCodes(child.diagnoses.map((d) => d.code), diagnosisCodes(facts));
        const docs = await this.childDocuments(childId);
        const aggregated = aggregateChildDocuments(childId, docs);
        Object.assign(facts, mergeQuestionFacts(facts, aggregated.questionFacts, state.facts));
        storedCodes = mergeDiagnosisCodes(storedCodes, diagnosisCodes(aggregated.questionFacts), diagnosisCodes(facts));
        const need = interviewNeed(aggregated, { ...facts, ...state.facts });
        if (need === "disability_percent_conflict") facts.disability_percent_conflict = true;
      }
    }
    Object.assign(facts, state.facts);
    const merged = withDiagnoses(facts, mergeDiagnosisCodes(storedCodes, diagnosisCodes(facts)));
    return { facts: merged, residence: this.residenceOf(merged), childId };
  }

  private syncSlots(state: InterviewState, facts: Record<string, unknown>) {
    state.slots = {
      ...(state.childName ? { child_name: state.childName } : {}),
      ...(typeof facts.child_age_years === "number" ? { child_age: facts.child_age_years } : {}),
      ...(typeof facts.residence === "string" ? { city: facts.residence } : {}),
      ...(typeof facts.disability_percent === "number" ? { disability_percent: facts.disability_percent } : {}),
      ...(typeof facts.diagnosis === "string" ? { diagnosis: facts.diagnosis } : {}),
    };
  }

  private askFacts(state: InterviewState): Record<string, unknown> {
    return { ...state.facts, ...(state.childName ? { child_name: state.childName } : {}) };
  }

  private async askQuestion(fact: string, state: InterviewState, lastUserText?: string): Promise<string> {
    const city = typeof state.facts.residence === "string" ? cityHe(state.facts.residence) : undefined;
    const question = await this.interviewer.ask({ fact, facts: this.askFacts(state), lastUserText, childName: state.childName, city });
    if (city && fact !== "residence" && question.includes(city)) return this.interviewer.ask({ fact, facts: this.askFacts(state), childName: state.childName });
    if (state.childName && city && question.includes(city) && !question.includes(state.childName)) {
      return fact === "diagnosis" ? `איזו אבחנה אצל ${state.childName}?` : question.replaceAll(city, state.childName);
    }
    return question;
  }

  private async childDocuments(childId: string): Promise<ProfileDocument[]> {
    const docs = await this.db.document.findMany({ where: { childId }, include: { fields: true } });
    return docs.map((doc) => ({
      id: doc.id,
      childId: doc.childId,
      kind: doc.kind,
      status: doc.status,
      failureCode: doc.failureCode,
      fields: doc.fields.map((field) => ({ fieldKey: field.fieldKey, value: field.value, quote: field.quote, parentConfirmed: field.parentConfirmed })),
    }));
  }

  /** I4/I3: пока документы читаются или в медицинском тексте нет диагноза, общий вопрос про диагноз не задаём. */
  private async documentQuestionGate(childId: string | null, ru: boolean): Promise<{ text: string; expectDiagnosis: boolean } | null> {
    if (!childId) return null;
    const docs = await this.childDocuments(childId);
    if (documentsStillReading(docs)) return { text: ru ? "Документы ещё читаются." : "המסמכים עדיין נקראים.", expectDiagnosis: false };
    const profile = await this.loadProfile(childId, { facts: {} });
    if (profile.facts.diagnosis !== undefined || (Array.isArray(profile.facts.diagnoses) && profile.facts.diagnoses.length)) return null;
    if (medicalDocumentMissingDiagnosis(docs)) {
      return { text: ru ? "В документе диагноз не найден. Укажите диагноз, пожалуйста." : "במסמך לא נמצאה אבחנה. ציינו בבקשה את האבחנה.", expectDiagnosis: true };
    }
    return null;
  }

  private async childNickname(childId: string | null): Promise<string | null> {
    if (!childId) return null;
    const child = await this.db.child.findUnique({ where: { id: childId }, select: { nickname: true } });
    return child?.nickname ?? null;
  }

  private async saveChildFacts(childId: string, facts: Record<string, unknown>) {
    const child = await this.db.child.findUnique({ where: { id: childId }, select: { facts: true } });
    if (!child) return;
    const previous = sanitizeFacts(child.facts as Record<string, unknown>);
    const mergedFacts = mergeDiagnoses(previous, facts);
    const toSave = { ...(child.facts as Record<string, unknown>), ...mergedFacts };
    delete toSave.child_age_years; // возраст считается по дате рождения
    delete toSave.child_age_months;
    delete toSave.child_age_days;
    await this.db.child.update({ where: { id: childId }, data: { facts: toSave as object } });
  }
}

export { AgentNotConnectedError };
