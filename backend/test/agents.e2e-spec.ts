import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import pg from "pg";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { AgentOrchestrator } from "../src/agents/agent-orchestrator";
import { answerChecked } from "../src/agents/pipeline";
import { ADVOCATE, AgentNotConnectedError, CHECKER, DOCUMENT_READER, type AdvocateOutput, type CheckVerdict, type ExpertOutput, type ReadResult } from "../src/agents/contracts";
import type { AgentName } from "../src/agents/contracts";
import { RETRIEVER } from "../src/knowledge/retriever";
import { LLM } from "../src/llm/llm.port";
import { NOTIFIER } from "../src/privacy/notifier";
import { RdsPrismaService } from "../src/rds/rds-prisma.service";
import { RemindersService } from "../src/reminders/reminders.service";
import { OBJECT_STORAGE } from "../src/storage/object-storage";
import { FakeStorage, KB_URL, resetDatabases, servicesAvailable, TEST_ENV, token } from "./helpers";

const DAY = 86_400_000;
const U1 = "33333333-3333-4333-8333-333333333333";
const U2 = "44444444-4444-4444-8444-444444444444";
const U3 = "55555555-5555-4555-8555-555555555555";
const U4 = "77777777-7777-4777-8777-777777777777";

Object.assign(process.env, TEST_ENV, {
  DAILY_MESSAGE_LIMIT: "10",
  DOC_FOLLOWUP_MS: "400",
});

const waitFor = async (fn: () => Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
};

// ---- управляемые «агенты»: тест подменяет поведение по месту ----
// «модель» для эксперта и проверяющего; в тесте включается через llmModels
const llmModels: Partial<Record<AgentName, string[]>> = {};
const llmCalls: AgentName[] = [];
const fakeLlm = {
  modelsFor: (a: AgentName) => llmModels[a] ?? [],
  structured: async (c: { agent: AgentName; user?: string; toolName?: string; schema: { parse(x: unknown): unknown } }) => fakeLlm.structuredWith("m", c),
  structuredWith: async (_m: string, c: { agent: AgentName; user?: string; toolName?: string; schema: { parse(x: unknown): unknown } }) => {
    llmCalls.push(c.agent);
    if (c.agent === "router") return c.schema.parse({ intent: /מה זה|зачем вы/.test(c.user ?? "") ? "clarify" : "interview" });
    if (c.agent === "interviewer") {
      if (c.toolName === "converse") return c.schema.parse({ text: "Это письмо: его содержимое я здесь не читаю, поля подтверждаются на экране документов." });
      if (c.toolName === "ask") return c.schema.parse({ text: "МОДЕЛЬ-ВОПРОС" });
      return c.schema.parse({ facts: [], dontKnow: false });
    }
    if (c.agent === "expert") {
      return c.schema.parse({ status: "answered", answerRu: "Пособие: 1 500 ₪ в месяц (проверено: 2026-01-01).", claims: [{ text: "сумма", slug: "disabled-child", quoteHe: "1 500" }], missingInfo: [] });
    }
    return c.schema.parse({ verdict: "approve", issue: "none", problems: [], caveatRu: "" });
  },
};
const approve: CheckVerdict = { verdict: "approve", issue: "none", problems: [], caveatRu: "" };
const fakes = {
  checker: null as null | ((i: { answerRu: string }) => Promise<CheckVerdict>),
  reader: null as null | (() => Promise<ReadResult>),
  advocate: null as null | ((i: { revision?: unknown }) => Promise<AdvocateOutput>),
};

describe("Платформа агентов: интервью, права, поля документов, обжалования, напоминания", () => {
  let available = false;
  let app: INestApplication;
  let db: RdsPrismaService;
  const storage = new FakeStorage();
  const mails: { ownerId: string; kind: string }[] = [];
  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  let t1: string, t1mfa: string, t2: string, t3: string, t4: string, t4mfa: string;
  const t = (name: string, fn: () => Promise<void>) =>
    it(name, async () => {
      if (!available) return console.warn(`пропущено (нет Postgres/Redis): ${name}`);
      await fn();
    });

  beforeAll(async () => {
    available = await servicesAvailable();
    if (!available) return;
    await resetDatabases();
    await seedKb();
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OBJECT_STORAGE).useValue(storage)
      .overrideProvider(NOTIFIER).useValue({
        documentsExpiring: async () => {},
        reminderDue: async (ownerId: string, i: { kind: string }) => void mails.push({ ownerId, kind: i.kind }),
      })
      .overrideProvider(LLM).useValue(fakeLlm)
      .overrideProvider(RETRIEVER).useValue({ retrieve: async () => [{ slug: "disabled-child", jurisdiction: "national", nameHe: "קצבת ילד נכה", anchor: "card", score: 1, content: "" }] })
      .overrideProvider(DOCUMENT_READER).useValue({ read: () => (fakes.reader ? fakes.reader() : Promise.reject(new AgentNotConnectedError("reader"))) })
      .overrideProvider(CHECKER).useValue({ check: (i: { answerRu: string }) => (fakes.checker ? fakes.checker(i) : Promise.reject(new AgentNotConnectedError("checker"))) })
      .overrideProvider(ADVOCATE).useValue({ draft: (i: { revision?: unknown }) => (fakes.advocate ? fakes.advocate(i) : Promise.reject(new AgentNotConnectedError("advocate"))) })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    db = app.get(RdsPrismaService);
    t1 = await token(U1);
    t1mfa = await token(U1, { aal: "aal2" });
    t2 = await token(U2, { aal: "aal2" });
    t3 = await token(U3);
    t4 = await token(U4);
    t4mfa = await token(U4, { aal: "aal2" });
  });

  afterAll(async () => {
    await app?.close();
  });

  async function seedKb() {
    const c = new pg.Client({ connectionString: KB_URL });
    await c.connect();
    const criteria = { and: [{ "<": [{ var: "child_age_years" }, 18] }, { ">=": [{ var: "disability_percent" }, 40] }] };
    const data = {
      amounts: [{ label: "Пособие", value: "1 500 ₪ в месяц", asOf: "2026" }],
      checkedAt: "2026-01-01",
      howToApply: "Заявление в Битуах Леуми",
      requiredDocuments: ["заключение врача"],
      appeal: { where: "ועדת ערר", deadlineDays: 90, steps: ["написать возражение", "приложить документы"] },
    };
    const refs = [{ url: "https://example.test/benefit", anchor: "a1", quote: "קצבת ילד נכה" }];
    const b = await c.query(`INSERT INTO "Benefit"(slug,"nameHe","nameRu",jurisdiction,status) VALUES ('disabled-child','קצבת ילד נכה','Пособие на ребёнка-инвалида','national','ACTIVE') RETURNING id`);
    await c.query(`INSERT INTO "BenefitVersion"("benefitId",version,data,criteria,"sourceRefs","approvedBy") VALUES ($1,1,$2,$3,$4,'test')`, [b.rows[0].id, JSON.stringify(data), JSON.stringify(criteria), JSON.stringify(refs)]);
    await c.end();
  }

  const makeChild = async (tok = t1) =>
    (await http().post("/api/children").set(auth(tok)).send({ nickname: "Дани", birthDate: "2018-03-01" }).expect(201)).body;

  // ---------- дети ----------
  let childId: string;
  t("дети: создание, чужой не видит, факты фильтруются, диагноз от родителя подтверждён", async () => {
    const child = await makeChild();
    childId = child.id;
    await http().get("/api/children").set(auth(t2)).expect(200, []);
    await http().get(`/api/children/${childId}`).set(auth(t2)).expect(404);
    await http().post("/api/children").set(auth(t1)).send({ nickname: "X", birthDate: "2999-01-01" }).expect(400);
    const patched = await http().patch(`/api/children/${childId}`).set(auth(t1)).send({ facts: { disability_percent: 75, evil: "x", children_count: -3 } }).expect(200);
    expect(patched.body.facts).toEqual({ disability_percent: 75 });
    const dx = await http().post(`/api/children/${childId}/diagnoses`).set(auth(t1)).send({ code: "adhd" }).expect(201);
    expect(dx.body.confirmedByParent).toBe(true);
    await http().post(`/api/children/${childId}/diagnoses`).set(auth(t1)).send({ code: "Bad Code!" }).expect(400);
  });

  // ---------- права ----------
  t("права: решение даёт код по критериям; недостающие факты превращаются в вопросы", async () => {
    const res = await http().get("/api/rights").query({ childId }).set(auth(t1)).expect(200);
    const b = res.body.benefits.find((x: { slug: string }) => x.slug === "disabled-child");
    expect(b.verdict).toBe("likely");
    expect(b.sources[0].url).toContain("example.test");
    expect(res.body.disclaimerRu).toBeTruthy();
    const persisted = await db.eligibilityAssessment.count({ where: { childId } });
    await http().get("/api/rights").query({ childId }).set(auth(t1)).expect(200);
    expect(await db.eligibilityAssessment.count({ where: { childId } })).toBe(persisted); // без изменений не дублируется
    await http().get("/api/rights").set(auth(t3)).expect(400).expect((r) => expect(r.body.code).toBe("CHILD_REQUIRED"));
    await http().get("/api/rights").query({ childId }).set(auth(t2)).expect(404);

    const c2 = await makeChild(t2);
    const unknown = await http().get("/api/rights").query({ childId: c2.id }).set(auth(t2)).expect(200);
    expect(unknown.body.benefits[0].verdict).toBe("unknown");
    expect(unknown.body.questions.length).toBeGreaterThan(0);
  });

  // ---------- интервью ----------
  t("интервью: код ведёт диалог, факты попадают в профиль ребёнка только через санитайзер", async () => {
    const conv = (await http().post("/api/conversations").set(auth(t3)).send({}).expect(201)).body;
    const send = async (text: string) => (await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t3)).send({ text }).expect(201)).body[1];
    const first = await send("Здравствуйте, ребёнку 8 лет, у него СДВГ");
    expect(first.content.length).toBeGreaterThan(5);
    const state = (await db.conversation.findUniqueOrThrow({ where: { id: conv.id } })).state as { facts: Record<string, unknown> };
    expect(state.facts.child_age_years).toBe(8);
    const off = await send("Какая сегодня погода на Марсе?");
    expect(off.content.length).toBeGreaterThan(5);
  });

  t("встречный вопрос посреди интервью: агент отвечает по существу и возвращается к вопросу", async () => {
    llmModels.router = ["haiku"];
    llmModels.interviewer = ["haiku"];
    try {
      const conv = (await http().post("/api/conversations").set(auth(t3)).send({}).expect(201)).body;
      const send = async (text: string) => (await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t3)).send({ text }).expect(201)).body[1].content as string;
      await send("Здравствуйте, ребёнку 9 лет");
      const r = await send("מה זה מסמך הזה");
      expect(r).toContain("Это письмо");
      expect(r).toContain("МОДЕЛЬ-ВОПРОС");
      expect(r).not.toContain("Отвечу на это чуть позже");
    } finally {
      delete llmModels.router;
      delete llmModels.interviewer;
    }
  });

  t("вопрос о правах, пока о ребёнке ничего не известно: не «в базе нет льгот», а переход к вопросам", async () => {
    const conv = (await http().post("/api/conversations").set(auth(t3)).send({}).expect(201)).body;
    const r = await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t3)).send({ text: "Что мне положено?" }).expect(201);
    const reply = r.body[1].content as string;
    expect(reply).not.toContain("אין הטבות שמתאימות");
    expect(reply).toContain("?");
  });

  t("память профиля: новый разговор открывается фразой «זוכר: …», «да» идёт дальше, поправка сохраняется, clearFacts стирает ответы", async () => {
    const child = await makeChild(t1);
    await http().patch(`/api/children/${child.id}`).set(auth(t1)).send({ facts: { disability_percent: 50, needs_constant_supervision: true, household_income_monthly: 9000, residence: "other:foo" } }).expect(200);
    const open = async () => {
      const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId: child.id }).expect(201)).body;
      const msgs = (await http().get(`/api/conversations/${conv.id}/messages`).set(auth(t1)).expect(200)).body as { role: string; content: string }[];
      return { conv, msgs };
    };
    const send = async (convId: string, text: string) => (await http().post(`/api/conversations/${convId}/messages`).set(auth(t1)).send({ text }).expect(201)).body[1].content as string;

    const a = await open();
    expect(a.msgs).toHaveLength(1);
    expect(a.msgs[0].role).toBe("ASSISTANT");
    expect(a.msgs[0].content).toMatch(/^זוכר: Дани, גיל \d+, נכות 50%, נדרשת השגחה קבועה\. הכול נכון\?$/);
    expect(a.msgs[0].content).not.toContain("9000"); // доход и чужие города не озвучиваются
    expect(a.msgs[0].content).not.toContain("foo");
    const yes = await send(a.conv.id, "כן");
    expect(yes).toContain("קצבת ילד נכה"); // главное известно: последний вопрос про пособие, а не повторный опрос
    expect(yes).not.toMatch(/^תודה, יש מספיק פרטים/); // шаблонного вступления нет
    expect(yes).not.toContain("נכות"); // известное не переспрашиваем

    const b = await open();
    await send(b.conv.id, "40%");
    const after = (await http().get(`/api/children/${child.id}`).set(auth(t1)).expect(200)).body;
    expect(after.facts.disability_percent).toBe(40);

    const c = await open();
    expect(await send(c.conv.id, "לא")).toContain("מה לשנות");

    await http().patch(`/api/children/${child.id}`).set(auth(t1)).send({ clearFacts: true }).expect(200).expect((r) => expect(r.body.facts).toEqual({}));
    const d = await open();
    expect(d.msgs).toHaveLength(0); // кроме имени и возраста помнить нечего
  });

  t("clearFacts переписывает уже сказанную фразу «זוכר:» и стирает факты разговора", async () => {
    const child = await makeChild(t1);
    await http().patch(`/api/children/${child.id}`).set(auth(t1)).send({ facts: { disability_percent: 50, needs_constant_supervision: false } }).expect(200);
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId: child.id }).expect(201)).body;
    const before = (await http().get(`/api/conversations/${conv.id}/messages`).set(auth(t1)).expect(200)).body as { content: string }[];
    expect(before[0].content).toContain("נכות 50%");
    await http().patch(`/api/children/${child.id}`).set(auth(t1)).send({ clearFacts: true }).expect(200);
    const after = (await http().get(`/api/conversations/${conv.id}/messages`).set(auth(t1)).expect(200)).body as { content: string }[];
    expect(after).toHaveLength(0);
  });

  t("удаление данных ребёнка: остаются имя и дата рождения, документы и переписка исчезают, чужой получает 403", async () => {
    const child = (await http().post("/api/children").set(auth(t1mfa)).send({ nickname: "נועה", birthDate: "2015-06-11" }).expect(201)).body;
    await http().patch(`/api/children/${child.id}`).set(auth(t1mfa)).send({ facts: { residence: "haifa", disability_percent: 50, diagnosis: "adhd" } }).expect(200);
    await http().post(`/api/children/${child.id}/diagnoses`).set(auth(t1mfa)).send({ code: "adhd" }).expect(201);
    const conv = (await http().post("/api/conversations").set(auth(t1mfa)).send({ childId: child.id }).expect(201)).body;
    await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t1mfa)).send({ text: "שלום" }).expect(201);
    fakes.reader = null;
    const up = await http().post("/api/documents/upload-url").set(auth(t1mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
    const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
    storage.simulateUpload(doc.s3Key, 2048, Buffer.from("%PDF-forget"));
    await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t1mfa)).expect(200);
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id: doc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    await db.extractedField.create({ data: { documentId: doc.id, fieldKey: "diagnosis", value: "adhd", quote: "ADHD" } });

    await http().delete(`/api/children/${child.id}/memory`).set(auth(t2)).expect(403);
    const kept = await db.child.findUniqueOrThrow({ where: { id: child.id } });
    expect(kept.facts).toMatchObject({ residence: "haifa", disability_percent: 50, diagnosis: "adhd", diagnoses: ["adhd"] });

    const forgotten = await http().delete(`/api/children/${child.id}/memory`).set(auth(t1mfa)).expect(200);
    expect(forgotten.body.nickname).toBe("נועה");
    expect(forgotten.body.birthDate).toBe("2015-06-11");
    expect(forgotten.body.facts).toEqual({});
    expect(forgotten.body.diagnoses).toEqual([]);

    const row = await db.child.findUniqueOrThrow({ where: { id: child.id } });
    expect(row.nickname).toBe("נועה");
    expect(row.birthDate.toISOString().slice(0, 10)).toBe("2015-06-11");
    expect(row.facts).toEqual({});
    expect(await db.diagnosis.count({ where: { childId: child.id } })).toBe(0);
    expect(await db.document.count({ where: { childId: child.id } })).toBe(0);
    expect(await db.extractedField.count({ where: { documentId: doc.id } })).toBe(0);
    expect(storage.objects.has(doc.s3Key)).toBe(false);
    expect(await db.conversation.count({ where: { childId: child.id } })).toBe(0);
    expect(await db.message.count({ where: { conversationId: conv.id } })).toBe(0);
    const audit = await db.auditLog.findFirst({ where: { action: "child.forget", entityId: child.id }, orderBy: { at: "desc" } });
    expect(audit?.actorId).toBe(U1);
    expect(JSON.stringify(audit?.meta ?? {})).not.toContain("haifa");
    expect(JSON.stringify(audit?.meta ?? {})).not.toContain("adhd");

    const again = (await http().get(`/api/children/${child.id}`).set(auth(t1mfa)).expect(200)).body;
    expect(again.facts).toEqual({});
    expect(again.diagnoses).toEqual([]);
    const fresh = (await http().post("/api/conversations").set(auth(t1mfa)).send({ childId: child.id }).expect(201)).body;
    const msgs = (await http().get(`/api/conversations/${fresh.id}/messages`).set(auth(t1mfa)).expect(200)).body as { content: string }[];
    expect(msgs[0]?.content ?? "").not.toContain("חיפה");
    expect(msgs[0]?.content ?? "").not.toContain("50%");
    expect(msgs[0]?.content ?? "").not.toContain("הפרעת קשב");
  });

  t("права в чате: ответ без LLM собирается кодом из базы, эксперт и проверяющий не нужны", async () => {
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId }).expect(201)).body;
    const r = await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t1)).send({ text: "Какие пособия мне положены?" }).expect(201);
    expect(r.body[1].content).toContain("קצבת ילד נכה");
    expect(r.body[1].content).toContain("ההחלטה היא של הגוף שנותן את ההטבה");
  });

  // ---------- эксперт и проверяющий на моделях ----------
  t("конкретный вопрос идёт к LLM-эксперту, ответ проходит проверяющего; без проверяющего родителю уходит fail closed", async () => {
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId }).expect(201)).body;
    const ask = async (text: string) => (await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t1)).send({ text }).expect(201)).body[1].content as string;

    Object.assign(llmModels, { expert: ["m"], checker: ["c"] });
    llmCalls.length = 0;
    fakes.checker = async () => approve;
    const ok = await ask("Какая сумма пособия на ребёнка-инвалида?");
    expect(ok).toContain("1 500");
    expect(ok).toContain("ההחלטה היא של הגוף שנותן את ההטבה");
    expect(llmCalls).toContain("expert");

    fakes.checker = null; // проверяющий не подключён
    const closed = await ask("А сумма пособия точно такая?");
    expect(closed).toContain("לא יכול לאשר");
    expect(closed).not.toContain("1 500");

    fakes.checker = async () => approve;
    llmCalls.length = 0;
    expect(await ask("Что мне положено?")).toContain("קצבת ילד נכה"); // общий обзор считает код
    expect(llmCalls).not.toContain("expert");
    delete llmModels.expert;
    delete llmModels.checker;
  });

  // ---------- fail closed ----------
  t("ответ LLM без проверяющего родителю не показывается", async () => {
    fakes.checker = null;
    const llmOut: ExpertOutput = {
      status: "answered", answerRu: "Вам положено 9 999 ₪.", missingInfo: [], evidence: [{ slug: "disabled-child", facts: ["1 500"] }],
      sources: [], origin: "llm",
    };
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId }).expect(201)).body;
    const orch = app.get(AgentOrchestrator);
    // принудительно «LLM-ответ»: вызываем конвейер напрямую
    const out = await answerChecked(
      { answer: async () => llmOut },
      { check: async () => { throw new AgentNotConnectedError("checker"); } },
      { question: "сколько?", profile: await orch.loadProfile(childId, { facts: {} }) },
    );
    expect(out.text).toContain("לא יכול לאשר");
    expect(out.text).not.toContain("9 999");
    expect(conv.id).toBeTruthy();
  });

  t("ответ LLM: проверяющий одобрил -> показываем; отклонил дважды -> закрыто", async () => {
    const profile = { facts: {}, childId: null };
    const mk = (txt: string): ExpertOutput => ({
      status: "answered",
      answerRu: txt,
      missingInfo: [],
      evidence: [],
      sources: [{ slug: "disabled-child", url: "https://example.test/benefit", quote: "1 500" }],
      claims: [{ text: txt, slug: "disabled-child", quoteHe: "1 500" }],
      origin: "llm",
    });
    const ok = await answerChecked({ answer: async () => mk("Хороший ответ.") }, { check: async () => approve }, { question: "q", profile });
    expect(ok.text).toContain("Хороший ответ");
    let calls = 0;
    const bad = await answerChecked(
      { answer: async () => (calls++, mk("Плохой ответ.")) },
      { check: async () => ({ verdict: "reject", issue: "wrong_number", problems: [{ claimId: "c1", claim: "c", issue: "wrong_number", explanation: "e" }], caveatRu: "" }) },
      { question: "q", profile },
    );
    expect(bad.text).toContain("לא יכול לאשר");
    expect(calls).toBe(2); // одна доработка
  });

  // ---------- дневной лимит ----------
  t("дневной лимит: 429 DAILY_LIMIT", async () => {
    const conv = (await http().post("/api/conversations").set(auth(t2)).send({}).expect(201)).body;
    await db.message.createMany({ data: Array.from({ length: 10 }, () => ({ conversationId: conv.id, role: "USER" as const, content: "x" })) });
    await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t2)).send({ text: "ещё" }).expect(429).expect((r) => expect(r.body.code).toBe("DAILY_LIMIT"));
  });

  // ---------- SSE ----------
  t("SSE: поток отдаёт messages и done", async () => {
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId }).expect(201)).body;
    const res = await http().post(`/api/conversations/${conv.id}/messages/stream`).set(auth(t1)).send({ text: "Привет" }).buffer(true).parse((r, cb) => {
      let s = "";
      r.on("data", (d: Buffer) => (s += d.toString()));
      r.on("end", () => cb(null, s));
    });
    expect(res.status).toBe(200);
    expect(String(res.body)).toContain("event: messages");
    expect(String(res.body)).toContain("event: done");
    await http().post(`/api/conversations/00000000-0000-4000-8000-000000000000/messages/stream`).set(auth(t1)).send({ text: "x" }).expect(404);
  });

  // ---------- поля документов ----------
  let docId: string;
  const uploadDoc = async (readerResult?: ReadResult) => {
    fakes.reader = readerResult ? async () => readerResult : null;
    const up = await http().post("/api/documents/upload-url").set(auth(t1mfa)).send({ mime: "application/pdf", childId }).expect(201);
    const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
    storage.simulateUpload(doc.s3Key, 2048, Buffer.from("%PDF-test"));
    await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t1mfa)).expect(200);
    await http().post("/api/documents/batch-close").set(auth(t1mfa)).send({ childId }).expect(200);
    return doc.id;
  };

  t("стереть и забыть: уходят документы, диагнозы, факты и переписка; имя и дата рождения остаются; нужен 2FA", async () => {
    const child = await makeChild(t2);
    await http().post(`/api/children/${child.id}/diagnoses`).set(auth(t2)).send({ code: "adhd" }).expect(201);
    await http().patch(`/api/children/${child.id}`).set(auth(t2)).send({ facts: { disability_percent: 50 } }).expect(200);
    const up = await http().post("/api/documents/upload-url").set(auth(t2)).send({ mime: "application/pdf", childId: child.id }).expect(201);
    const conv = (await http().post("/api/conversations").set(auth(t2)).send({ childId: child.id }).expect(201)).body;

    await http().delete(`/api/children/${child.id}/memory`).set(auth(t1)).expect(403);
    await http().delete(`/api/children/${child.id}/memory`).set(auth(t1mfa)).expect(403);
    const forgotten = (await http().delete(`/api/children/${child.id}/memory`).set(auth(t2)).expect(200)).body;

    expect(forgotten).toMatchObject({ nickname: "Дани", birthDate: "2018-03-01", facts: {}, diagnoses: [] });
    expect(await db.document.findUnique({ where: { id: up.body.documentId } })).toBeNull();
    await http().get(`/api/conversations/${conv.id}/messages`).set(auth(t2)).expect(404);
  });

  t("документ без подключённого читающего: NEEDS_REVIEW + READER_UNAVAILABLE, можно добавить поля вручную", async () => {
    docId = await uploadDoc();
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id: docId } }))?.status === "NEEDS_REVIEW")).toBe(true);
    const d = await db.document.findUniqueOrThrow({ where: { id: docId } });
    expect(d.failureCode).toBe("READER_UNAVAILABLE");
    await http().post(`/api/documents/${docId}/fields`).set(auth(t1mfa)).send({ fieldKey: "evil_key", value: "1" }).expect(400);
    await http().post(`/api/documents/${docId}/fields`).set(auth(t1mfa)).send({ fieldKey: "disability_percent", value: "60" }).expect(201);
  });

  t("три файла подряд дают одно автосообщение, повторная загрузка того же содержимого даёт новое сообщение по новому файлу", async () => {
    const child = await makeChild();
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId: child.id }).expect(201)).body;
    const reads: ReadResult[] = [
      { kind: "other", fields: [{ fieldKey: "benefit", value: "החלטת ביטוח לאומי", quote: "גמלת ילד נכה מ-01/09/2026 עד 31/08/2027" }, { fieldKey: "disability_percent", value: "75" }] },
      { kind: "medical", fields: [{ fieldKey: "benefit", value: "מסמך רפואי", quote: "אבחנה" }, { fieldKey: "decision_date", value: "01/09/2026" }] },
      { kind: "other", fields: [{ fieldKey: "benefit", value: "letter", quote: "מכתב מחלקת החינוך" }] },
    ];
    for (const read of reads) {
      fakes.reader = async () => read;
      const up = await http().post("/api/documents/upload-url").set(auth(t1mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
      const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
      storage.simulateUpload(doc.s3Key, 2048, Buffer.from("%PDF-batch"));
      await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t1mfa)).expect(200);
      expect(await waitFor(async () => (await db.document.findUnique({ where: { id: doc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    }
    await http().post("/api/documents/batch-close").set(auth(t1mfa)).send({ childId: child.id }).expect(200);
    const followups = async () =>
      ((await http().get(`/api/conversations/${conv.id}/messages`).set(auth(t1)).set("Accept-Language", "he").expect(200)).body as { role: string; content: string }[]).filter(
        (message) => message.role === "ASSISTANT" && message.content.includes("יש עוד מסמכים?"),
      );
    expect(await waitFor(async () => (await followups()).length === 1, 8000)).toBe(true);
    const text = (await followups())[0].content;
    expect(text).toContain("החלטת ביטוח לאומי");
    expect(text).toContain("מסמך רפואי");
    expect(text).toContain("מכתב מחלקת החינוך");
    expect(text).toContain("https://example.test/benefit");
    expect(text.match(/יש עוד מסמכים\?/g)).toHaveLength(1);
    expect(text).not.toContain("02.90.03");

    fakes.reader = async () => reads[0];
    const again = await http().post("/api/documents/upload-url").set(auth(t1mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
    const againDoc = await db.document.findUniqueOrThrow({ where: { id: again.body.documentId } });
    storage.simulateUpload(againDoc.s3Key, 2048, Buffer.from("%PDF-batch"));
    await http().post(`/api/documents/${againDoc.id}/confirm`).set(auth(t1mfa)).expect(200);
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id: againDoc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    await http().post("/api/documents/batch-close").set(auth(t1mfa)).send({ childId: child.id }).expect(200);
    expect(await waitFor(async () => (await followups()).length === 2, 8000)).toBe(true);
  });

  t("три файла при открытом чате дают ровно одно сообщение ассистента сверх приветствия", async () => {
    const child = await makeChild();
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId: child.id }).expect(201)).body;
    const before = ((await http().get(`/api/conversations/${conv.id}/messages`).set(auth(t1)).expect(200)).body as { role: string }[]).filter((message) => message.role === "ASSISTANT").length;
    const reads: ReadResult[] = [
      { kind: "other", fields: [{ fieldKey: "benefit", value: "החלטת ביטוח לאומי", quote: "גמלת ילד נכה" }] },
      { kind: "medical", fields: [{ fieldKey: "benefit", value: "מסמך רפואי", quote: "אבחנה" }] },
      { kind: "other", fields: [{ fieldKey: "benefit", value: "letter", quote: "מכתב מחלקת החינוך" }] },
    ];
    for (const read of reads) {
      fakes.reader = async () => read;
      const up = await http().post("/api/documents/upload-url").set(auth(t1mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
      const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
      storage.simulateUpload(doc.s3Key, 2048, Buffer.from("%PDF-open-chat"));
      await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t1mfa)).expect(200);
      expect(await waitFor(async () => (await db.document.findUnique({ where: { id: doc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const mid = ((await http().get(`/api/conversations/${conv.id}/messages`).set(auth(t1)).expect(200)).body as { role: string }[]).filter((message) => message.role === "ASSISTANT");
    expect(mid).toHaveLength(before);
    await http().post("/api/documents/batch-close").set(auth(t1mfa)).send({ childId: child.id }).expect(200);
    expect(await waitFor(async () => {
      const rows = ((await http().get(`/api/conversations/${conv.id}/messages`).set(auth(t1)).expect(200)).body as { role: string; content: string }[]).filter((message) => message.role === "ASSISTANT");
      return rows.length === before + 1 && rows.some((message) => message.content.includes("יש עוד מסמכים?"));
    }, 8000)).toBe(true);
  });

  t("два разных файла с одинаковыми полями оба попадают в автоответ", async () => {
    const child = await makeChild();
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId: child.id }).expect(201)).body;
    fakes.reader = async () => ({ kind: "other", fields: [{ fieldKey: "benefit", value: "החלטת ביטוח לאומי", quote: "גמלת ילד נכה" }, { fieldKey: "disability_percent", value: "50" }] });
    const ids: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const up = await http().post("/api/documents/upload-url").set(auth(t1mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
      const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
      storage.simulateUpload(doc.s3Key, 2048, Buffer.from(`%PDF-same-${i}`));
      await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t1mfa)).expect(200);
      expect(await waitFor(async () => (await db.document.findUnique({ where: { id: doc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);
      ids.push(doc.id);
    }
    expect(ids[0]).not.toBe(ids[1]);
    expect(await db.document.count({ where: { childId: child.id } })).toBe(2);
    await http().post("/api/documents/batch-close").set(auth(t1mfa)).send({ childId: child.id }).expect(200);
    expect(await waitFor(async () => {
      const rows = (await http().get(`/api/conversations/${conv.id}/messages`).set(auth(t1)).expect(200)).body as { role: string; content: string }[];
      const follow = rows.filter((message) => message.role === "ASSISTANT" && message.content.includes("יש עוד מסמכים?"));
      return follow.length === 1 && (follow[0].content.match(/החלטת ביטוח לאומי/g) ?? []).length === 2;
    }, 8000)).toBe(true);
  });

  t("прочитанное попадает в профиль только после подтверждения родителем", async () => {
    const id = await uploadDoc({ kind: "medical", fields: [{ fieldKey: "disability_percent", value: "80", quote: "80%" }, { fieldKey: "diagnosis", value: "autism" }] });
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    let child = await db.child.findUniqueOrThrow({ where: { id: childId } });
    expect((child.facts as Record<string, unknown>).disability_percent).toBe(60); // прочитанное (80) пока не применено
    const fields = (await http().get(`/api/documents/${id}/fields`).set(auth(t1mfa)).expect(200)).body.fields;
    expect(fields).toHaveLength(2);
    await http().post(`/api/documents/${id}/fields/confirm`).set(auth(t2)).send({ confirmAll: true }).expect(404);
    await http().post(`/api/documents/${id}/fields/confirm`).set(auth(t1mfa)).send({ confirmAll: true }).expect(200);
    child = await db.child.findUniqueOrThrow({ where: { id: childId } });
    expect((child.facts as Record<string, unknown>).disability_percent).toBe(80);
    expect(await db.document.findUnique({ where: { id } }).then((d) => d?.status)).toBe("READY");
  });

  t("вопрос «מה אומר?» после документа: ответ разбором документа, поля вносятся в профиль после «כן»", async () => {
    const id = await uploadDoc({ kind: "medical", fields: [{ fieldKey: "benefit", value: "זו החלטה של הביטוח הלאומי על גמלת ילד נכה." }, { fieldKey: "disability_percent", value: "55", quote: "55%" }] });
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId }).expect(201)).body;
    const ask = await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t1)).send({ text: "מה אומר?" }).expect(201);
    const reply = ask.body[1].content as string;
    expect(reply).toContain("גמלת ילד נכה");
    expect(reply).toContain("נכות 55%");
    expect(reply).not.toContain("אענה על זה");
    await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t1)).send({ text: "כן" }).expect(201);
    const child = await db.child.findUniqueOrThrow({ where: { id: childId } });
    expect((child.facts as Record<string, unknown>).disability_percent).toBe(55);
    const rows = await db.extractedField.findMany({ where: { documentId: id } });
    expect(rows.find((f) => f.fieldKey === "disability_percent")?.parentConfirmed).toBe(true);
  });

  t("анонс документа отключён: пачечный автоответ пишет одно сообщение, повтор announce ничего не добавляет", async () => {
    const id = await uploadDoc({ kind: "medical", fields: [{ fieldKey: "benefit", value: "זו החלטה של הביטוח הלאומי על גמלת ילד נכה." }, { fieldKey: "disability_percent", value: "58", quote: "58%" }] });
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId }).expect(201)).body;
    await http().post(`/api/conversations/${conv.id}/documents/${id}/announce`).set(auth(t2)).expect(404);
    const r = await http().post(`/api/conversations/${conv.id}/documents/${id}/announce`).set(auth(t1mfa)).expect(201);
    expect(r.body).toEqual([]);
    const again = await http().post(`/api/conversations/${conv.id}/documents/${id}/announce`).set(auth(t1mfa)).expect(201);
    expect(again.body).toEqual([]);
  });

  t("сценарий Даниэла: город не становится именем, диагноз из письма, цифры только с источником", async () => {
    const child = (await http().post("/api/children").set(auth(t4)).send({ nickname: "דניאלה", birthDate: "2015-06-01" }).expect(201)).body;
    const conv = (await http().post("/api/conversations").set(auth(t4)).send({ childId: child.id }).expect(201)).body;
    const send = async (text: string) => (await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t4)).send({ text }).expect(201)).body[1].content as string;
    const replies: string[] = [];
    replies.push(await send("בת שלי דניאלה בת 11 50% נכות"));
    if (/אבחנה/.test(replies[0]) && !/עיר/.test(replies[0])) replies.push(await send("לא יודע"));
    const cityAsk = replies[replies.length - 1];
    if (/עיר/.test(cityAsk)) replies.push(await send("קרני שומרון"));
    const afterCity = replies[replies.length - 1];
    expect(afterCity).not.toMatch(/קרני/);
    expect(replies.join("\n")).not.toMatch(/אבחנה.{0,20}קרני|קרני\?/);

    fakes.reader = async () => ({
      kind: "medical",
      fields: [
        { fieldKey: "benefit", value: "זו החלטה של הביטוח הלאומי על גמלת ילד נכה. מ-01/09/2026 עד 31/08/2027 נקבעו 50%. ערעור על הקביעה הרפואית: תוך 90 יום מקבלת ההודעה." },
        { fieldKey: "diagnosis", value: "anxiety", quote: "F41.9 חרדה" },
        { fieldKey: "disability_percent", value: "50", quote: "50%" },
      ],
    });
    const up = await http().post("/api/documents/upload-url").set(auth(t4mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
    const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
    storage.simulateUpload(doc.s3Key, 2048, Buffer.from("%PDF-test"));
    await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t4mfa)).expect(200);
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id: doc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);

    const about = await send("מה אומר?");
    expect(about.split("\n")[0]).toMatch(/גמלת ילד נכה/);
    expect(about.split("\n")[0]).toMatch(/דניאלה/);
    expect(about).not.toContain("איזו אבחנה");
    expect(about).not.toMatch(/קרני/);
    if (/90/.test(about)) expect(about).toMatch(/לפי המכתב שלכם|https?:\/\//);
    if (/50%/.test(about)) expect(about).toMatch(/לפי המכתב שלכם|מהמסמך|https?:\/\//);
    const bareRule = about.replace(/לפי המכתב שלכם:[^.]*\.?/g, "").replace(/https?:\/\/\S+/g, "");
    expect(bareRule).not.toMatch(/90\s*יום/);
  });

  t("повторный вопрос «מה אומר?»: предложение внести поля документа повторяется, диагноз из документа не переспрашивается", async () => {
    const id = await uploadDoc({ kind: "medical", fields: [{ fieldKey: "benefit", value: "זו החלטה של הביטוח הלאומי על גמלת ילד נכה." }, { fieldKey: "diagnosis", value: "anxiety", quote: "F41.9 חרדה" }, { fieldKey: "disability_percent", value: "50", quote: "50%" }] });
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    const conv = (await http().post("/api/conversations").set(auth(t1)).send({ childId }).expect(201)).body;
    const ask = await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t1)).send({ text: "מה אומר?" }).expect(201);
    const reply = ask.body[1].content as string;
    expect(reply).toContain("אבחנה: חרדה");
    expect(reply).not.toContain("איזו אבחנה");
  });

  t("два диагноза в одном документе оба попадают в Diagnosis после подтверждения", async () => {
    const child = await makeChild(t4);
    const conv = (await http().post("/api/conversations").set(auth(t4)).send({ childId: child.id }).expect(201)).body;
    fakes.reader = async () => ({ kind: "medical", fields: [{ fieldKey: "diagnosis", value: "adhd" }, { fieldKey: "diagnosis", value: "ptsd" }, { fieldKey: "benefit", value: "מסמך רפואי" }] });
    const up = await http().post("/api/documents/upload-url").set(auth(t4mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
    const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
    storage.simulateUpload(doc.s3Key, 2048, Buffer.from("%PDF-dx"));
    await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t4mfa)).expect(200);
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id: doc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t4)).send({ text: "מה אומר?" }).expect(201);
    await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t4)).send({ text: "כן" }).expect(201);
    const codes = (await db.diagnosis.findMany({ where: { childId: child.id }, orderBy: { code: "asc" } })).map((row) => row.code);
    expect(codes).toEqual(["adhd", "ptsd"]);
    const stored = await db.child.findUniqueOrThrow({ where: { id: child.id } });
    expect((stored.facts as { diagnoses?: string[] }).diagnoses).toEqual(expect.arrayContaining(["adhd", "ptsd"]));
  });

  t("документ прочитан, но не подтверждён: диагноз не спрашивают", async () => {
    const child = await makeChild(t4);
    const conv = (await http().post("/api/conversations").set(auth(t4)).send({ childId: child.id }).expect(201)).body;
    fakes.reader = async () => ({ kind: "medical", fields: [{ fieldKey: "diagnosis", value: "adhd" }, { fieldKey: "disability_percent", value: "50" }, { fieldKey: "benefit", value: "מסמך רפואי" }] });
    const up = await http().post("/api/documents/upload-url").set(auth(t4mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
    const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
    storage.simulateUpload(doc.s3Key, 2048, Buffer.from("%PDF-dx2"));
    await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t4mfa)).expect(200);
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id: doc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    const reply = (await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t4)).send({ text: "אין עוד" }).expect(201)).body[1].content as string;
    expect(reply).not.toMatch(/איזו אבחנה|אבחנה קיבלתם|какой диагноз/i);
    expect(await db.diagnosis.count({ where: { childId: child.id } })).toBe(0);
  });

  t("письмо БЛ 50% затем письмо школы без процента: после אין עוד процент не спрашивают", async () => {
    const child = await makeChild(t4);
    const conv = (await http().post("/api/conversations").set(auth(t4)).send({ childId: child.id }).expect(201)).body;
    const reads: ReadResult[] = [
      { kind: "other", fields: [{ fieldKey: "benefit", value: "החלטת ביטוח לאומי", quote: "גמלת ילד נכה" }, { fieldKey: "disability_percent", value: "50" }, { fieldKey: "diagnosis", value: "anxiety" }] },
      { kind: "other", fields: [{ fieldKey: "benefit", value: "letter", quote: "מכתב מחלקת החינוך" }] },
    ];
    for (const read of reads) {
      fakes.reader = async () => read;
      const up = await http().post("/api/documents/upload-url").set(auth(t4mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
      const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
      storage.simulateUpload(doc.s3Key, 2048, Buffer.from("%PDF-pct"));
      await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t4mfa)).expect(200);
      expect(await waitFor(async () => (await db.document.findUnique({ where: { id: doc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    }
    const reply = (await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t4)).send({ text: "אין עוד" }).expect(201)).body[1].content as string;
    expect(reply).not.toMatch(/איזה אחוז נכות|какой процент/i);
  });

  t("40% и 70% до подтверждения дают конфликт процентов", async () => {
    const child = await makeChild(t4);
    const conv = (await http().post("/api/conversations").set(auth(t4)).send({ childId: child.id }).expect(201)).body;
    for (const percent of ["40", "70"]) {
      fakes.reader = async () => ({ kind: "medical", fields: [{ fieldKey: "disability_percent", value: percent }, { fieldKey: "diagnosis", value: "adhd" }, { fieldKey: "benefit", value: "מסמך רפואי" }] });
      const up = await http().post("/api/documents/upload-url").set(auth(t4mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
      const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
      storage.simulateUpload(doc.s3Key, 2048, Buffer.from(`%PDF-${percent}`));
      await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t4mfa)).expect(200);
      expect(await waitFor(async () => (await db.document.findUnique({ where: { id: doc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    }
    const percents = (await db.extractedField.findMany({ where: { document: { childId: child.id }, fieldKey: "disability_percent" } })).map((field) => field.value).sort();
    expect(percents).toEqual(["40", "70"]);
    const reply = (await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t4)).send({ text: "אין עוד" }).expect(201)).body[1].content as string;
    expect(reply).toMatch(/אחוזי נכות שונים|разн/);
    const stored = await db.child.findUniqueOrThrow({ where: { id: child.id } });
    expect((stored.facts as { disability_percent?: number }).disability_percent).toBeUndefined();
  });

  t("медицинский текст без словарного диагноза: диагноз не найден", async () => {
    const child = await makeChild(t4);
    const conv = (await http().post("/api/conversations").set(auth(t4)).send({ childId: child.id }).expect(201)).body;
    fakes.reader = async () => ({ kind: "medical", fields: [{ fieldKey: "benefit", value: "מסמך רפואי", quote: "נבדק במרפאה" }] });
    const up = await http().post("/api/documents/upload-url").set(auth(t4mfa)).send({ mime: "application/pdf", childId: child.id }).expect(201);
    const doc = await db.document.findUniqueOrThrow({ where: { id: up.body.documentId } });
    storage.simulateUpload(doc.s3Key, 2048, Buffer.from("%PDF-nodx"));
    await http().post(`/api/documents/${doc.id}/confirm`).set(auth(t4mfa)).expect(200);
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id: doc.id } }))?.status === "NEEDS_REVIEW")).toBe(true);
    const reply = (await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t4)).send({ text: "документов больше нет" }).expect(201)).body[1].content as string;
    expect(reply).toMatch(/диагноз не найден/i);
    expect(reply).not.toMatch(/Какой диагноз вам указали/);
  });

  t("אין עוד во время PROCESSING: документы ещё читаются", async () => {
    const child = await makeChild(t4);
    const conv = (await http().post("/api/conversations").set(auth(t4)).send({ childId: child.id }).expect(201)).body;
    await db.document.create({
      data: { ownerId: U4, childId: child.id, s3Key: `e2e/processing-${child.id}`, mime: "application/pdf", status: "PROCESSING" },
    });
    const reply = (await http().post(`/api/conversations/${conv.id}/messages`).set(auth(t4)).send({ text: "אין עוד" }).expect(201)).body[1].content as string;
    expect(reply).toMatch(/עדיין נקראים|ещё читаются/);
    expect(reply).not.toMatch(/איזו אבחנה|אבחנה קיבלתם/);
  });

  // ---------- обжалования ----------
  let refusalDoc: string;
  let appealId: string;
  t("обжалование: создаётся со сроком, ставит напоминания; чужой не видит", async () => {
    refusalDoc = await uploadDoc({ kind: "refusal", fields: [{ fieldKey: "refusal_reason", value: "процент ниже порога" }] });
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id: refusalDoc } }))?.status === "NEEDS_REVIEW")).toBe(true);
    const deadline = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10);
    const a = await http().post("/api/appeals").set(auth(t1)).send({ childId, benefitSlug: "disabled-child", refusalDocumentId: refusalDoc, deadline }).expect(201);
    appealId = a.body.id;
    expect(await db.reminder.count({ where: { ownerId: U1, sentAt: null, payload: { path: ["appealId"], equals: appealId } } })).toBe(2);
    await http().get(`/api/appeals/${appealId}`).set(auth(t2)).expect(404);
    await http().post("/api/appeals").set(auth(t1)).send({ benefitSlug: "nope" }).expect(400);
    const list = await http().get("/api/appeals").set(auth(t1)).expect(200);
    expect(list.body).toHaveLength(1);
  });

  t("черновик: без агента 501, пока поля письма не подтверждены 409", async () => {
    await http().post(`/api/appeals/${appealId}/drafts`).set(auth(t1)).expect(409).expect((r) => expect(r.body.code).toBe("FIELDS_NOT_CONFIRMED"));
    await http().post(`/api/documents/${refusalDoc}/fields/confirm`).set(auth(t1mfa)).send({ confirmAll: true }).expect(200);
    fakes.advocate = null;
    await http().post(`/api/appeals/${appealId}/drafts`).set(auth(t1)).expect(501).expect((r) => expect(r.body.code).toBe("AGENT_NOT_CONNECTED"));
  });

  t("черновик: без проверяющего 503; одобрен -> версия с оговоркой и сроком; отклонён дважды -> 422", async () => {
    const out: AdvocateOutput = { draftRu: "Прошу пересмотреть решение.", missingInfo: ["номер дела"], evidence: [] };
    fakes.advocate = async () => out;
    fakes.checker = null;
    await http().post(`/api/appeals/${appealId}/drafts`).set(auth(t1)).expect(503).expect((r) => expect(r.body.code).toBe("DRAFT_UNVERIFIED"));

    fakes.checker = async () => approve;
    const ok = await http().post(`/api/appeals/${appealId}/drafts`).set(auth(t1)).expect(201);
    expect(ok.body.version).toBe(1);
    expect(ok.body.text).toContain("Прошу пересмотреть");
    expect(ok.body.text).toContain("номер дела");
    expect(ok.body.text).toContain("не является юридической консультацией");

    let calls = 0;
    fakes.advocate = async () => (calls++, out);
    fakes.checker = async () => ({ verdict: "reject", issue: "unsupported", problems: [{ claimId: "c1", claim: "c", issue: "unsupported", explanation: "e" }], caveatRu: "" });
    await http().post(`/api/appeals/${appealId}/drafts`).set(auth(t1)).expect(422).expect((r) => expect(r.body.code).toBe("DRAFT_REJECTED"));
    expect(calls).toBe(2);

    const manual = await http().post(`/api/appeals/${appealId}/drafts/manual`).set(auth(t1)).send({ text: "Моя версия." }).expect(201);
    expect(manual.body.version).toBe(2);
    const full = await http().get(`/api/appeals/${appealId}`).set(auth(t1)).expect(200);
    expect(full.body.drafts.map((d: { version: number }) => d.version)).toEqual([2, 1]);
  });

  t("обжалование: перенос срока перестраивает напоминания, закрытие их снимает", async () => {
    const newDeadline = new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10);
    await http().patch(`/api/appeals/${appealId}`).set(auth(t1)).send({ deadline: newDeadline }).expect(200);
    expect(await db.reminder.count({ where: { sentAt: null, payload: { path: ["appealId"], equals: appealId } } })).toBe(1); // 7 дней уже в прошлом
    await http().patch(`/api/appeals/${appealId}`).set(auth(t1)).send({ status: "SUBMITTED" }).expect(200);
    expect(await db.reminder.count({ where: { sentAt: null, payload: { path: ["appealId"], equals: appealId } } })).toBe(0);
  });

  // ---------- напоминания ----------
  t("напоминания: отправляются в срок, один раз, закрытые обжалования пропускаются", async () => {
    const a = await db.appeal.create({ data: { ownerId: U1, childId, status: "DRAFTING", deadline: new Date(Date.now() + 2 * DAY) } });
    const closed = await db.appeal.create({ data: { ownerId: U1, childId, status: "CLOSED", deadline: new Date(Date.now() + 2 * DAY) } });
    for (const ap of [a, closed]) {
      await db.reminder.create({ data: { ownerId: U1, childId, kind: "appeal_deadline", dueAt: new Date(Date.now() - 1000), payload: { appealId: ap.id, deadline: ap.deadline!.toISOString() } } });
    }
    mails.length = 0;
    const svc = app.get(RemindersService);
    await svc.sendDue();
    expect(mails).toHaveLength(1);
    await svc.sendDue();
    expect(mails).toHaveLength(1);
    const list = await http().get("/api/reminders").set(auth(t1)).expect(200);
    expect(Array.isArray(list.body)).toBe(true);
  });

  // ---------- обзор ----------
  t("overview: сводка для главного экрана", async () => {
    const o = await http().get("/api/overview").set(auth(t1)).expect(200);
    expect(o.body.children).toBeGreaterThanOrEqual(1);
    expect(o.body.conversation.started).toBe(true);
    expect(o.body.documents.count).toBeGreaterThanOrEqual(2);
    expect(o.body.rights.likely).toBeGreaterThanOrEqual(1);
    const empty = await token("66666666-6666-4666-8666-666666666666");
    const e = await http().get("/api/overview").set(auth(empty)).expect(200);
    expect(e.body).toMatchObject({ children: 0, conversation: { started: false }, documents: { count: 0 } });
  });
});
