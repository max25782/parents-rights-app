import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import * as OTPAuth from "otpauth";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { GOOGLE_CLIENT, type GoogleProfile } from "../src/auth/google.client";
import { EMAIL_SENDER } from "../src/mail/email-sender";
import { RdsPrismaService } from "../src/rds/rds-prisma.service";
import { OBJECT_STORAGE } from "../src/storage/object-storage";
import { FakeStorage, resetDatabases, servicesAvailable, TEST_ENV } from "./helpers";

Object.assign(process.env, TEST_ENV, { MAIL_FROM: "no-reply@example.test" });

const EMAIL = "parent@example.test";
const PASSWORD = "correct horse battery";

describe("Авторизация: регистрация, email, вход, 2FA, сброс пароля", () => {
  let available = false;
  let app: INestApplication;
  let db: RdsPrismaService;
  const mails: { to: string; text: string }[] = [];
  /** вместо Google: код авторизации это ключ заранее заданного профиля */
  const profiles = new Map<string, GoogleProfile>();
  const google = {
    authUrl: (state: string) => `https://accounts.google.test/auth?state=${state}`,
    exchange: async (code: string) => profiles.get(code)!,
  };
  const googleSignIn = async (profile: Partial<GoogleProfile> & Pick<GoogleProfile, "sub" | "email">) => {
    profiles.set(profile.sub, { emailVerified: true, ...profile });
    const start = await http().get("/api/auth/google").expect(302);
    const state = new URL(start.headers.location).searchParams.get("state")!;
    return http().get(`/api/auth/google/callback?code=${profile.sub}&state=${state}`).set("Cookie", cookieOf(start)).expect(302);
  };
  const googleAccess = async (res: request.Response) => {
    const session = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("pr_refresh="))!.split(";")[0];
    return (await http().post("/api/auth/refresh").set("Cookie", session).expect(200)).body.accessToken as string;
  };
  const http = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const linkToken = () => /#token=([\w-]+)/.exec(mails.at(-1)!.text)![1];
  const cookieOf = (res: request.Response) => (res.headers["set-cookie"] as unknown as string[])[0].split(";")[0];
  const login = (password = PASSWORD) => http().post("/api/auth/login").send({ email: EMAIL, password });
  const t = (name: string, fn: () => Promise<void>) =>
    it(name, async () => {
      if (!available) return console.warn(`пропущено (нет Postgres/Redis): ${name}`);
      await fn();
    });

  let totp: OTPAuth.TOTP;
  let recoveryCodes: string[];

  beforeAll(async () => {
    available = await servicesAvailable();
    if (!available) return;
    await resetDatabases();
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OBJECT_STORAGE).useValue(new FakeStorage())
      .overrideProvider(GOOGLE_CLIENT).useValue(google)
      .overrideProvider(EMAIL_SENDER).useValue({ send: async (m: { to: string; text: string }) => void mails.push(m) })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    db = app.get(RdsPrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  t("регистрация: короткий пароль отклоняется, в базе только argon2-хэш", async () => {
    await http().post("/api/auth/register").send({ email: EMAIL, password: "short" }).expect(400);
    await http().post("/api/auth/register").send({ email: "  Parent@Example.TEST ", password: PASSWORD }).expect(202);
    const user = await db.user.findUniqueOrThrow({ where: { email: EMAIL } });
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(mails.at(-1)!.to).toBe(EMAIL);
  });

  t("без подтверждения email вход закрыт; повторная регистрация не подменяет пароль", async () => {
    await login().expect(403).expect((r) => expect(r.body.code).toBe("EMAIL_NOT_VERIFIED"));
    await http().post("/api/auth/register").send({ email: EMAIL, password: "attacker password" }).expect(202);
    await login("attacker password").expect(401);
  });

  t("ссылка подтверждения одноразовая", async () => {
    const token = linkToken();
    await http().post("/api/auth/verify-email").send({ token }).expect(200);
    await http().post("/api/auth/verify-email").send({ token }).expect(400).expect((r) => expect(r.body.code).toBe("INVALID_LINK"));
  });

  t("вход, refresh с ротацией, выход", async () => {
    await login("wrong password").expect(401).expect((r) => expect(r.body.code).toBe("INVALID_CREDENTIALS"));
    const res = await login().expect(200);
    expect(String(res.headers["set-cookie"])).toMatch(/HttpOnly.*SameSite=Strict/);
    await http().get("/api/auth/me").set(bearer(res.body.accessToken)).expect(200, { email: EMAIL, hasPassword: true, totpEnabled: false, mfaPassed: false });

    const first = cookieOf(res);
    const refreshed = await http().post("/api/auth/refresh").set("Cookie", first).expect(200);
    await http().post("/api/auth/refresh").set("Cookie", first).expect(401); // старый токен уже использован
    await http().post("/api/auth/logout").set("Cookie", cookieOf(refreshed)).expect(204);
    await http().get("/api/auth/me").set(bearer(refreshed.body.accessToken)).expect(401);
  });

  t("2FA: без неё документы закрыты, после подключения открыты", async () => {
    const access = (await login().expect(200)).body.accessToken as string;
    await http().post("/api/documents/upload-url").set(bearer(access)).send({ mime: "application/pdf" }).expect(403).expect((r) => expect(r.body.code).toBe("MFA_REQUIRED"));

    await http().post("/api/auth/totp/setup").set(bearer(access)).send({ password: "wrong password" }).expect(400);
    const setup = await http().post("/api/auth/totp/setup").set(bearer(access)).send({ password: PASSWORD }).expect(200);
    expect(setup.body.qr).toMatch(/^data:image\/png/);
    totp = OTPAuth.URI.parse(setup.body.otpauthUrl) as OTPAuth.TOTP;
    expect((await db.user.findUniqueOrThrow({ where: { email: EMAIL } })).totpSecret).not.toContain(setup.body.secret);

    await http().post("/api/auth/totp/enable").set(bearer(access)).send({ code: "000000" === totp.generate() ? "000001" : "000000" }).expect(400);
    const enabled = await http().post("/api/auth/totp/enable").set(bearer(access)).send({ code: totp.generate() }).expect(200);
    recoveryCodes = enabled.body.recoveryCodes;
    expect(recoveryCodes).toHaveLength(10);
    await http().post("/api/documents/upload-url").set(bearer(access)).send({ mime: "application/pdf" }).expect(201);
    await http().post("/api/auth/totp/setup").set(bearer(access)).send({ password: PASSWORD }).expect(409);
  });

  t("новая сессия: пароля мало, код не принимается дважды, резервный код одноразовый", async () => {
    const access = (await login().expect(200)).body.accessToken as string;
    await http().get("/api/documents/00000000-0000-4000-8000-000000000000/download-url").set(bearer(access)).expect(403);
    // этот 30-секундный шаг уже потрачен при подключении
    await http().post("/api/auth/totp/verify").set(bearer(access)).send({ code: totp.generate() }).expect(400);
    await http().post("/api/auth/totp/verify").set(bearer(access)).send({ code: recoveryCodes[0] }).expect(200);
    await http().get("/api/auth/me").set(bearer(access)).expect((r) => expect(r.body.mfaPassed).toBe(true));

    const other = (await login().expect(200)).body.accessToken as string;
    await http().post("/api/auth/totp/verify").set(bearer(other)).send({ code: recoveryCodes[0] }).expect(400);
  });

  t("сброс пароля закрывает все сессии и не отключает 2FA", async () => {
    const before = (await login().expect(200)).body.accessToken as string;
    mails.length = 0;
    await http().post("/api/auth/forgot-password").send({ email: "nobody@example.test" }).expect(202);
    expect(mails).toHaveLength(0);
    await http().post("/api/auth/forgot-password").send({ email: EMAIL }).expect(202);
    await http().post("/api/auth/reset-password").send({ token: linkToken(), password: "brand new password" }).expect(200);
    await http().get("/api/auth/me").set(bearer(before)).expect(401);
    await login().expect(401);
    const after = (await login("brand new password").expect(200)).body.accessToken as string;
    await http().get("/api/auth/me").set(bearer(after)).expect((r) => expect(r.body).toMatchObject({ totpEnabled: true, mfaPassed: false }));
  });

  t("перебор пароля ограничен", async () => {
    let status = 0;
    for (let i = 0; i < 11 && status !== 429; i++) status = (await login("guess guess guess")).status;
    expect(status).toBe(429);
  });

  t("чужая подпись и dev-local без разрешения не проходят", async () => {
    await http().get("/api/auth/me").expect(401);
    await http().get("/api/auth/me").set(bearer("dev-local")).expect(401);
    await http().get("/api/auth/me").set(bearer("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln")).expect(401);
  });

  t("Google: без своего state в cookie вход не проходит", async () => {
    const start = await http().get("/api/auth/google").expect(302);
    expect(String(start.headers["set-cookie"])).toMatch(/pr_oauth=.*HttpOnly.*SameSite=Lax/);
    profiles.set("forged", { sub: "forged", email: "forged@gmail.com", emailVerified: true });
    const res = await http().get("/api/auth/google/callback?code=forged&state=guess").set("Cookie", cookieOf(start)).expect(302);
    expect(res.headers.location).toContain("/login#error=GOOGLE_FAILED");
    expect(String(res.headers["set-cookie"])).not.toContain("pr_refresh=");
    expect(await db.user.findUnique({ where: { email: "forged@gmail.com" } })).toBeNull();
  });

  t("Google: новый пользователь без пароля; вход не заменяет 2FA", async () => {
    const res = await googleSignIn({ sub: "g-new", email: "new@gmail.com" });
    expect(res.headers.location).toBe("http://localhost:3000/home");
    const access = await googleAccess(res);
    await http().get("/api/auth/me").set(bearer(access)).expect(200, { email: "new@gmail.com", hasPassword: false, totpEnabled: false, mfaPassed: false });
    await http().post("/api/documents/upload-url").set(bearer(access)).send({ mime: "application/pdf" }).expect(403);
    await http().post("/api/auth/login").send({ email: "new@gmail.com", password: "any password here" }).expect(401);
    await http().post("/api/auth/totp/setup").set(bearer(access)).send({}).expect(200);

    const user = await db.user.findUniqueOrThrow({ where: { email: "new@gmail.com" } });
    await db.session.updateMany({ where: { userId: user.id }, data: { createdAt: new Date(Date.now() - 11 * 60 * 1000) } });
    await http().post("/api/auth/totp/setup").set(bearer(access)).send({}).expect(400).expect((r) => expect(r.body.code).toBe("REAUTH_REQUIRED"));

    // тот же sub находит ту же запись, даже если адрес в Google сменился
    await googleSignIn({ sub: "g-new", email: "renamed@gmail.com" });
    expect(await db.user.findUnique({ where: { email: "renamed@gmail.com" } })).toBeNull();
  });

  t("Google: чужая неподтверждённая регистрация не даёт захватить аккаунт", async () => {
    const email = "victim@gmail.com";
    mails.length = 0;
    await http().post("/api/auth/register").send({ email, password: "attacker password" }).expect(202);
    const attackerLink = linkToken();
    await googleSignIn({ sub: "g-victim", email });
    await http().post("/api/auth/verify-email").send({ token: attackerLink }).expect(400);
    await http().post("/api/auth/login").send({ email, password: "attacker password" }).expect(401);
  });

  t("Google: подтверждённая запись привязывается только для Gmail и Workspace", async () => {
    for (const email of ["own@gmail.com", "own@example.test"]) {
      mails.length = 0;
      await http().post("/api/auth/register").send({ email, password: PASSWORD }).expect(202);
      await http().post("/api/auth/verify-email").send({ token: linkToken() }).expect(200);
    }
    expect((await googleSignIn({ sub: "g-own", email: "own@gmail.com" })).headers.location).toContain("/home");
    await http().post("/api/auth/login").send({ email: "own@gmail.com", password: PASSWORD }).expect(200);

    const refused = await googleSignIn({ sub: "g-other", email: "own@example.test" });
    expect(refused.headers.location).toContain("error=ACCOUNT_EXISTS");
    const unverified = await googleSignIn({ sub: "g-unverified", email: "x@gmail.com", emailVerified: false });
    expect(unverified.headers.location).toContain("error=GOOGLE_EMAIL_UNVERIFIED");
  });
});
