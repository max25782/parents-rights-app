import { Inject, Injectable, Logger } from "@nestjs/common";
import { ASKABLE, sanitizeFacts } from "../knowledge/fact-catalog";
import { KnowledgeService } from "../knowledge/knowledge.service";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import {
  AgentNotConnectedError,
  CHECKER,
  INTERVIEWER,
  RIGHTS_EXPERT,
  ROUTER,
  type CheckerAgent,
  type FamilyProfile,
  type InterviewerAgent,
  type Intent,
  type RightsExpertAgent,
  type RouterAgent,
} from "./contracts";
import { answerChecked } from "./pipeline";
import { aggregateChildDocuments, interviewNeed } from "../documents/child-document-profile";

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
};

const EMPTY: InterviewState = { step: "interview", facts: {}, expecting: [], asked: {}, skipped: [] };

/** Факты, которые считаются по документам и профилю ребёнка, а не спрашиваются. */
const DERIVED = new Set(["child_age_months", "child_age_days"]);

/** Базовые вопросы, если в базе знаний критерии права не заполнены. */
const CORE_FACTS = ["child_age_years", "diagnosis", "disability_percent", "residence"];

const CONFIRM_YES = /^(?:כן|נכון|הכול נכון|הכל נכון|בסדר|מאשר|מאשרת|да|верно|всё верно|все верно|правильно|ок|ok|yes)[.!\s]*$/iu;
const CONFIRM_NO = /^(?:לא|לא נכון|нет|неверно|не так|no)[.!\s]*$/iu;
const DIAGNOSIS_HE: Record<string, string> = {
  adhd: "הפרעת קשב וריכוז",
  autism: "אוטיזם",
  developmental_delay: "עיכוב התפתחותי",
  learning_disability: "לקות למידה",
  epilepsy: "אפילפסיה",
  cerebral_palsy: "שיתוק מוחין",
  down_syndrome: "תסמונת דאון",
};
const CITY_HE: Record<string, string> = { haifa: "חיפה", "tel-aviv": "תל אביב", "beer-sheva": "באר שבע", "karnei-shomron": "קרני שומרון" };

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
  ) {}

  async reply(ctx: ReplyContext, emit: (e: AgentEvent) => void = () => {}): Promise<ReplyResult> {
    const state: InterviewState = { ...EMPTY, ...(ctx.state as Partial<InterviewState>) };
    state.facts = { ...state.facts };
    const profile = await this.loadProfile(ctx.childId, state);

    if (/^(אין עוד|אין לי מסמכים כרגע|документов больше нет|документов пока нет)[.!\s]*$/iu.test(ctx.userText.trim())) {
      state.confirmingProfile = false;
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
        side = await this.interviewer.converse({ userText: ctx.userText, history: ctx.history.slice(-6), pendingFact: state.expecting[0], facts: state.facts, intent });
      } catch (e) {
        this.log.warn(`собеседник недоступен: ${(e as Error).message}`);
      }
    }
    if (!side) {
      side =
        intent === "smalltalk"
          ? "שלום! אני עוזר להבין אילו קצבאות וזכויות יכולות להיות למשפחה של ילד עם צרכים מיוחדים. נתחיל בכמה שאלות?"
          : "אענה על זה עוד מעט: קודם כמה שאלות הבהרה.";
    }
    const fact = state.expecting[0] ?? (await this.pickNext(profile, state));
    if (!fact) return { text: side, state };
    const next: InterviewState = { ...state, expecting: [fact], asked: { ...state.asked, [fact]: state.expecting[0] ? (state.asked[fact] ?? 0) : (state.asked[fact] ?? 0) + 1 } };
    let question: string;
    try {
      question = await this.interviewer.ask({ fact, facts: state.facts, lastUserText: ctx.userText });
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
      const q = await this.interviewer.ask({ fact, facts: state.facts });
      return { ...r, text: `${r.text}\n\n${q}` };
    } catch {
      return r;
    }
  }

  // ---------- интервью ----------
  private async interview(ctx: ReplyContext, state: InterviewState, profile: FamilyProfile, emit: (e: AgentEvent) => void): Promise<ReplyResult> {
    let extracted: { facts: Record<string, unknown>; skipped: string[] } = { facts: {}, skipped: [] };
    try {
      extracted = await this.interviewer.extract({ userText: ctx.userText, expecting: state.expecting, facts: state.facts });
    } catch (e) {
      this.log.warn(`интервьюер не смог разобрать ответ: ${(e as Error).message}`);
    }
    const clean = sanitizeFacts(extracted.facts);
    const gotAny = Object.keys(clean).length > 0 || extracted.skipped.length > 0;
    Object.assign(state.facts, clean);
    state.skipped = [...new Set([...state.skipped, ...extracted.skipped.filter((k) => ASKABLE.includes(k))])];
    if (ctx.childId && Object.keys(clean).length) await this.saveChildFacts(ctx.childId, clean);

    return this.nextStep(ctx, state, profile, emit, gotAny || !ctx.history.length ? "" : "לא הבנתי את התשובה. ");
  }

  /** Следующий вопрос по критериям базы или, когда спрашивать больше нечего, ответ про права. */
  private async nextStep(ctx: ReplyContext, state: InterviewState, profile: FamilyProfile, emit: (e: AgentEvent) => void, prefix: string): Promise<ReplyResult> {
    const merged: FamilyProfile = { ...profile, facts: { ...profile.facts, ...state.facts }, residence: this.residenceOf({ ...profile.facts, ...state.facts }) };
    const next = await this.pickNext(merged, state);

    if (!next) {
      emit({ type: "status", text: "Собираю, что положено по базе…" });
      const r = await this.rights(ctx, { ...state, expecting: [] }, merged, "תודה, יש מספיק פרטים. ", "מה מגיע לי?");
      return { ...r, state: { ...(r.state ?? state), step: "rights", expecting: [] } };
    }

    state.asked[next] = (state.asked[next] ?? 0) + 1;
    state.expecting = [next];
    let question: string;
    try {
      question = merged.facts.disability_percent_conflict === true && next === "disability_percent"
        ? "במסמכים מופיעים אחוזי נכות שונים. איזה אחוז נכון?"
        : await this.interviewer.ask({ fact: next, facts: state.facts, lastUserText: ctx.userText });
    } catch {
      question = "ספרו בבקשה עוד על הילד.";
    }
    return { text: prefix + question, state, actions: next === "diagnosis" ? [{ type: "upload_document" }] : undefined };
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
    const dx = child.diagnoses[0]?.code ?? (typeof facts.diagnosis === "string" ? facts.diagnosis : undefined);
    if (dx && DIAGNOSIS_HE[dx]) parts.push(DIAGNOSIS_HE[dx]);
    if (facts.needs_constant_supervision === true) parts.push("נדרשת השגחה קבועה");
    else if (facts.needs_constant_supervision === false) parts.push("ללא השגחה קבועה");
    if (facts.studies_in_special_education === true) parts.push("חינוך מיוחד");
    else if (facts.studies_in_special_education === false) parts.push("כיתה רגילה");
    const city = typeof facts.residence === "string" ? CITY_HE[facts.residence] : undefined; // other:… не озвучиваем
    if (city) parts.push(city);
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

    let extracted: { facts: Record<string, unknown>; skipped: string[] } = { facts: {}, skipped: [] };
    try {
      extracted = await this.interviewer.extract({ userText: t, expecting: /%/.test(t) ? ["disability_percent"] : [], facts: state.facts });
    } catch (e) {
      this.log.warn(`поправку к профилю не разобрать: ${(e as Error).message}`);
    }
    const clean = sanitizeFacts(extracted.facts);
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
    const open = (k: string) => ASKABLE.includes(k) && !DERIVED.has(k) && profile.facts[k] === undefined && !(k === "diagnosis" && Array.isArray(profile.facts.diagnoses) && profile.facts.diagnoses.length > 0) && !state.skipped.includes(k) && (state.asked[k] ?? 0) < 2;
    const byKb = keys.find(open);
    if (byKb) return byKb;
    // у льгот в базе ещё нет критериев: задаём базовые вопросы, чтобы эксперту было от чего искать
    if (keys.length === 0 && !(await this.knowledge.hasCriteria())) return CORE_FACTS.find(open) ?? null;
    return null;
  }

  // ---------- права ----------
  private async rights(ctx: ReplyContext, state: InterviewState, profile: FamilyProfile, lead = "", question = ctx.userText): Promise<ReplyResult> {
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
    if (!lead && knowsNothing && res.output?.origin === "deterministic" && (res.status === "no_data" || res.status === "needs_info")) {
      return this.sideTalk(ctx, state, profile, "clarify");
    }
    const date = res.output?.checkedAt ?? new Date().toISOString().slice(0, 10);
    const noLocal = merged.residence?.startsWith("other:") ? "\n\nלעיר שלכם עדיין אין הטבות מקומיות במאגר, ולכן למעלה רק הטבות ארציות." : "";
    const text = res.status === "fail_closed" ? res.text : lead + res.text + noLocal + FOOTER(date);
    return { text, state: { ...state, step: "rights" }, actions: [{ type: "open_rights" }] };
  }

  // ---------- профиль ----------
  private residenceOf(facts: Record<string, unknown>): string | undefined {
    const r = facts.residence;
    return typeof r === "string" && r && !r.startsWith("other:") ? r : undefined;
  }

  /** Факты из карточки ребёнка + возраст по дате рождения + подтверждённые диагнозы + то, что сказано в этом диалоге. */
  async loadProfile(childId: string | null, state: Pick<InterviewState, "facts">): Promise<FamilyProfile> {
    const facts: Record<string, unknown> = {};
    if (childId) {
      const child = await this.db.child.findUnique({ where: { id: childId }, include: { diagnoses: { where: { confirmedByParent: true }, orderBy: { createdAt: "asc" } } } });
      if (child) {
        Object.assign(facts, sanitizeFacts(child.facts as Record<string, unknown>));
        const days = Math.floor((Date.now() - child.birthDate.getTime()) / 86_400_000);
        facts.child_age_days = days;
        facts.child_age_months = Math.floor(days / 30.4375);
        facts.child_age_years = Math.floor(days / 365.25);
        const codes = child.diagnoses.map((item) => item.code);
        if (codes[0]) facts.diagnosis = codes[0];
        if (codes.length) facts.diagnoses = codes;
        const docs = await this.db.document.findMany({ where: { childId }, include: { fields: true } });
        const aggregated = aggregateChildDocuments(childId, docs.map((doc) => ({
          id: doc.id,
          childId: doc.childId,
          kind: doc.kind,
          status: doc.status,
          failureCode: doc.failureCode,
          fields: doc.fields.map((field) => ({ fieldKey: field.fieldKey, value: field.value, quote: field.quote, parentConfirmed: field.parentConfirmed })),
        })));
        if (aggregated.facts.diagnoses) facts.diagnoses = aggregated.facts.diagnoses;
        if (aggregated.conflicts.length && state.facts.disability_percent === undefined) delete facts.disability_percent;
        const need = interviewNeed(aggregated, { ...facts, ...state.facts });
        if (need === "disability_percent_conflict") facts.disability_percent_conflict = true;
      }
    }
    Object.assign(facts, state.facts);
    return { facts, residence: this.residenceOf(facts), childId };
  }

  private async saveChildFacts(childId: string, facts: Record<string, unknown>) {
    const child = await this.db.child.findUnique({ where: { id: childId }, select: { facts: true } });
    if (!child) return;
    const toSave = { ...(child.facts as Record<string, unknown>), ...facts };
    delete toSave.child_age_years; // возраст считается по дате рождения
    delete toSave.child_age_months;
    delete toSave.child_age_days;
    await this.db.child.update({ where: { id: childId }, data: { facts: toSave as object } });
  }
}

export { AgentNotConnectedError };
