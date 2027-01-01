import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AgentNotConnectedError, DOCUMENT_READER } from "../src/agents/contracts";
import { AppModule } from "../src/app.module";
import { NoticeService } from "../src/privacy/notice.service";
import { NOTIFIER } from "../src/privacy/notifier";
import { SupabaseAdminService } from "../src/privacy/supabase-admin.service";
import { SweeperService } from "../src/privacy/sweeper.service";
import { RdsPrismaService } from "../src/rds/rds-prisma.service";
import { OBJECT_STORAGE } from "../src/storage/object-storage";
import { FakeStorage, JWT_SECRET, KB_URL, RDS_URL, resetDatabases, servicesAvailable, SUPABASE_URL, TEST_REDIS_URL, token } from "./helpers";

const DAY = 24 * 3600 * 1000;
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

Object.assign(process.env, {
  RDS_DATABASE_URL: RDS_URL,
  KB_DATABASE_URL: KB_URL,
  REDIS_URL: TEST_REDIS_URL,
  SUPABASE_URL,
  SUPABASE_JWT_SECRET: JWT_SECRET,
  S3_BUCKET_DOCS: "test-bucket",
  MAX_UPLOAD_MB: "1",
});

const waitFor = async (fn: () => Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
};

describe("API: вход, документы, переписка, срок хранения", () => {
  let available = false;
  let app: INestApplication;
  let db: RdsPrismaService;
  const storage = new FakeStorage();
  const notified: { ownerId: string; count: number }[] = [];
  const supabaseFake = { configured: false, deleted: [] as string[], async deleteUser(id: string) { this.deleted.push(id); } };

  let tokenA: string;
  let tokenA2: string;
  let tokenB: string;
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const t = (name: string, fn: () => Promise<void>) =>
    it(name, async () => {
      if (!available) return console.warn(`пропущено (нет Postgres/Redis): ${name}`);
      await fn();
    });

  beforeAll(async () => {
    available = await servicesAvailable();
    if (!available) return;
    await resetDatabases();
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OBJECT_STORAGE).useValue(storage)
      .overrideProvider(DOCUMENT_READER).useValue({ read: () => Promise.reject(new AgentNotConnectedError("reader")) }) // не зависеть от локального OCR на машине
      .overrideProvider(NOTIFIER).useValue({ documentsExpiring: async (ownerId: string, i: { count: number }) => void notified.push({ ownerId, count: i.count }) })
      .overrideProvider(SupabaseAdminService).useValue(supabaseFake)
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    db = app.get(RdsPrismaService);
    tokenA = await token(USER_A);
    tokenA2 = await token(USER_A, { aal: "aal2" });
    tokenB = await token(USER_B, { aal: "aal2" });
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());

  t("health отвечает без токена и видит обе базы", async () => {
    await http().get("/api/health").expect(200, { status: "ok" });
  });

  t("без токена и с мусорным токеном: 401", async () => {
    await http().get("/api/conversations").expect(401);
    await http().get("/api/conversations").set(auth("garbage")).expect(401);
    await http().get("/api/knowledge/benefits/x").expect(401);
  });

  let convId: string;
  t("чат: создаётся со сроком 30 дней, сообщение получает ответ, чужой не видит", async () => {
    const created = await http().post("/api/conversations").set(auth(tokenA)).send({}).expect(201);
    convId = created.body.id;
    expect(new Date(created.body.expiresAt).getTime() - Date.now()).toBeGreaterThan(29.9 * DAY);
    expect(new Date(created.body.expiresAt).getTime() - Date.now()).toBeLessThan(30.1 * DAY);

    const sent = await http().post(`/api/conversations/${convId}/messages`).set(auth(tokenA)).send({ text: "Ребёнку 8 лет, СДВГ" }).expect(201);
    expect(sent.body.map((m: { role: string }) => m.role)).toEqual(["USER", "ASSISTANT"]);
    const list = await http().get(`/api/conversations/${convId}/messages`).set(auth(tokenA)).expect(200);
    expect(list.body).toHaveLength(2);

    await http().get(`/api/conversations/${convId}/messages`).set(auth(tokenB)).expect(404);
    await http().post(`/api/conversations/${convId}/messages`).set(auth(tokenA)).send({ text: "   " }).expect(400);
  });

  let docId: string;
  let docKey: string;
  t("загрузка документов: без второго фактора 403, с ним выдаётся форма для S3", async () => {
    await http().post("/api/documents/upload-url").set(auth(tokenA)).send({ mime: "application/pdf" }).expect(403).expect((r) => expect(r.body.code).toBe("MFA_REQUIRED"));
    await http().post("/api/documents/upload-url").set(auth(tokenA2)).send({ mime: "application/zip" }).expect(400);

    const res = await http().post("/api/documents/upload-url").set(auth(tokenA2)).send({ mime: "application/pdf" }).expect(201);
    docId = res.body.documentId;
    expect(res.body.upload.url).toContain("fake-s3");
    const doc = await db.document.findUniqueOrThrow({ where: { id: docId } });
    docKey = doc.s3Key;
    expect(docKey.startsWith(`docs/${USER_A}/`)).toBe(true);
    expect(doc.expiresAt!.getTime() - Date.now()).toBeGreaterThan(29.9 * DAY);
    expect(storage.posts.at(-1)).toMatchObject({ key: docKey, retention: "30d", maxBytes: 1024 * 1024 });
  });

  t("confirm: пока файла нет, 409; после загрузки статус UPLOADED, воркер BullMQ берёт документ в работу", async () => {
    await http().post(`/api/documents/${docId}/confirm`).set(auth(tokenA2)).expect(409);
    storage.simulateUpload(docKey, 4096);
    await http().post(`/api/documents/${docId}/confirm`).set(auth(tokenB)).expect(404); // чужой
    const ok = await http().post(`/api/documents/${docId}/confirm`).set(auth(tokenA2)).expect(200);
    expect(ok.body.status).toBe("UPLOADED");
    expect(await waitFor(async () => (await db.document.findUnique({ where: { id: docId } }))?.status === "NEEDS_REVIEW")).toBe(true); // читающий агент ещё не подключён: документ уходит родителю на ручной разбор

    const list = await http().get("/api/documents").set(auth(tokenA)).expect(200);
    expect(list.body.map((d: { id: string }) => d.id)).toEqual([docId]);
    await http().get("/api/documents").set(auth(tokenB)).expect(200, []);
    const dl = await http().get(`/api/documents/${docId}/download-url`).set(auth(tokenA)).expect(200);
    expect(dl.body.url).toContain("download");
    await http().get(`/api/documents/${docId}/download-url`).set(auth(tokenB)).expect(404);
  });

  t("слишком большой файл отклоняется и удаляется", async () => {
    const res = await http().post("/api/documents/upload-url").set(auth(tokenA2)).send({ mime: "image/png" }).expect(201);
    const doc = await db.document.findUniqueOrThrow({ where: { id: res.body.documentId } });
    storage.simulateUpload(doc.s3Key, 5 * 1024 * 1024);
    await http().post(`/api/documents/${doc.id}/confirm`).set(auth(tokenA2)).expect(413);
    expect(await db.document.findUnique({ where: { id: doc.id } })).toBeNull();
    expect(storage.objects.has(doc.s3Key)).toBe(false);
  });

  t("срок хранения: «навсегда» только с согласием, теги S3 и сроки пересчитываются", async () => {
    await http().put("/api/privacy/retention").set(auth(tokenA)).send({ mode: "FOREVER" }).expect(400).expect((r) => expect(r.body.code).toBe("CONSENT_REQUIRED"));
    await http().put("/api/privacy/retention").set(auth(tokenA)).send({ mode: "UNTIL_DATE", consent: true, keepUntil: "2020-01-01" }).expect(400);

    await http().put("/api/privacy/retention").set(auth(tokenA)).send({ mode: "FOREVER", consent: true }).expect(200);
    expect((await db.document.findUniqueOrThrow({ where: { id: docId } })).expiresAt).toBeNull();
    expect((await db.conversation.findUniqueOrThrow({ where: { id: convId } })).expiresAt).toBeNull();
    expect(storage.objects.get(docKey)!.tag).toBe("keep");

    // новый чат при режиме «навсегда» тоже не получает срока
    const c2 = await http().post("/api/conversations").set(auth(tokenA)).send({}).expect(201);
    expect(c2.body.expiresAt).toBeNull();
    await db.conversation.delete({ where: { id: c2.body.id } });

    await http().put("/api/privacy/retention").set(auth(tokenA)).send({ mode: "DEFAULT_30D" }).expect(200);
    const back = await db.document.findUniqueOrThrow({ where: { id: docId } });
    expect(back.expiresAt!.getTime() - Date.now()).toBeGreaterThan(29.9 * DAY); // отсчёт от сегодня, не мгновенное удаление
    expect(storage.objects.get(docKey)!.tag).toBe("30d");
    const got = await http().get("/api/privacy/retention").set(auth(tokenA)).expect(200);
    expect(got.body).toMatchObject({ mode: "DEFAULT_30D", defaultDays: 30 });
  });

  t("чистка: просроченное удаляется (файл и запись, чат с сообщениями), «хранить» не трогается, сбой S3 не теряет запись", async () => {
    const sweeper = app.get(SweeperService);
    await db.extractedField.create({ data: { documentId: docId, fieldKey: "decision_date", value: "unknown", quote: "02.90.03" } });
    await db.document.update({ where: { id: docId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await db.conversation.update({ where: { id: convId }, data: { expiresAt: new Date(Date.now() - 1000) } });

    storage.failDelete = true;
    const failed = await sweeper.sweep();
    expect(failed.failed).toBe(1);
    expect(await db.document.findUnique({ where: { id: docId } })).not.toBeNull(); // запись осталась, повторим
    expect(storage.objects.has(docKey)).toBe(true);
    storage.failDelete = false;

    const done = await sweeper.sweep();
    expect(failed.conversations + done.conversations).toBe(1); // чат удаляется уже при первом проходе, сбой S3 его не держит
    expect(done).toMatchObject({ documents: 1, failed: 0 });
    expect(await db.document.findUnique({ where: { id: docId } })).toBeNull();
    expect(await db.extractedField.count({ where: { documentId: docId } })).toBe(0);
    expect(storage.objects.has(docKey)).toBe(false);
    expect(await db.conversation.findUnique({ where: { id: convId } })).toBeNull();
    expect(await db.message.count({ where: { conversationId: convId } })).toBe(0);

    // документ без срока (родитель выбрал хранить) не удаляется, даже если он старый
    const keep = await db.document.create({ data: { ownerId: USER_A, s3Key: `docs/${USER_A}/keep`, mime: "application/pdf", status: "READY", uploadedAt: new Date(Date.now() - 400 * DAY), expiresAt: null } });
    await sweeper.sweep();
    expect(await db.document.findUnique({ where: { id: keep.id } })).not.toBeNull();
    await db.document.delete({ where: { id: keep.id } });

    // незавершённая загрузка старше суток чистится
    const stale = await db.document.create({ data: { ownerId: USER_A, s3Key: `docs/${USER_A}/stale`, mime: "image/png", status: "UPLOADING", uploadedAt: new Date(Date.now() - 2 * DAY), expiresAt: new Date(Date.now() + 28 * DAY) } });
    expect((await sweeper.sweep()).staleUploads).toBe(1);
    expect(await db.document.findUnique({ where: { id: stale.id } })).toBeNull();
  });

  t("предупреждения: за 7 и за 2 дня, каждое один раз", async () => {
    const notices = app.get(NoticeService);
    notified.length = 0;
    const d5 = await db.document.create({ data: { ownerId: USER_A, s3Key: `docs/${USER_A}/n5`, mime: "application/pdf", status: "READY", expiresAt: new Date(Date.now() + 5 * DAY) } });
    await db.document.create({ data: { ownerId: USER_A, s3Key: `docs/${USER_A}/far`, mime: "application/pdf", status: "READY", expiresAt: new Date(Date.now() + 20 * DAY) } });

    expect(await notices.notifyUpcoming()).toEqual({ owners: 1, documents: 1 });
    expect(await notices.notifyUpcoming()).toEqual({ owners: 0, documents: 0 }); // повторно не шлём
    await db.document.update({ where: { id: d5.id }, data: { expiresAt: new Date(Date.now() + 1 * DAY) } });
    expect(await notices.notifyUpcoming()).toEqual({ owners: 1, documents: 1 }); // «за 2 дня»
    expect(await notices.notifyUpcoming()).toEqual({ owners: 0, documents: 0 });
    expect(notified).toHaveLength(2);
    await db.document.deleteMany({ where: { ownerId: USER_A } });
  });

  t("«удалить всё обо мне»: нужно подтверждение, чужие данные не затронуты, шаги записаны", async () => {
    // данные пользователя B и A
    const childB = await db.child.create({ data: { ownerId: USER_B, nickname: "Б", birthDate: new Date("2018-05-01") } });
    await db.diagnosis.create({ data: { childId: childB.id, code: "adhd" } });
    const dB = await db.document.create({ data: { ownerId: USER_B, childId: childB.id, s3Key: `docs/${USER_B}/b1`, mime: "application/pdf", status: "READY", expiresAt: new Date(Date.now() + 10 * DAY) } });
    storage.objects.set(dB.s3Key, { size: 10, tag: "30d" });
    const convB = await db.conversation.create({ data: { ownerId: USER_B } });
    await db.message.create({ data: { conversationId: convB.id, role: "USER", content: "привет" } });
    await db.ownerSettings.create({ data: { ownerId: USER_B } });
    const childA = await db.child.create({ data: { ownerId: USER_A, nickname: "А", birthDate: new Date("2016-01-01") } });
    await db.auditLog.create({ data: { actorId: USER_B, action: "test" } });

    await http().delete("/api/privacy/my-data").set(auth(tokenB)).send({}).expect(400);

    // Supabase не настроен: данные удалены, но аккаунт остался, запрос помечен незавершённым
    const partial = await http().delete("/api/privacy/my-data").set(auth(tokenB)).send({ confirm: "DELETE" }).expect(200);
    expect(partial.body.completed).toBe(false);
    expect(partial.body.steps.map((s: { name: string; status: string }) => `${s.name}:${s.status}`)).toEqual(["s3:ok", "rds:ok", "supabase:skipped"]);
    expect(await db.child.count({ where: { ownerId: USER_B } })).toBe(0);
    expect(await db.diagnosis.count()).toBe(0);
    expect(await db.message.count({ where: { conversationId: convB.id } })).toBe(0);
    expect(storage.objects.has(dB.s3Key)).toBe(false);
    expect(await db.auditLog.count({ where: { actorId: USER_B } })).toBe(0); // связь журнала с человеком оборвана
    expect(await db.child.findUnique({ where: { id: childA.id } })).not.toBeNull(); // чужое на месте

    // Supabase настроен: аккаунт тоже удаляется
    supabaseFake.configured = true;
    const full = await http().delete("/api/privacy/my-data").set(auth(tokenB)).send({ confirm: "DELETE" }).expect(200);
    expect(full.body.completed).toBe(true);
    expect(supabaseFake.deleted).toEqual([USER_B]);
    expect(await db.deletionRequest.count({ where: { ownerId: USER_B, completedAt: { not: null } } })).toBe(1);
  });
});
