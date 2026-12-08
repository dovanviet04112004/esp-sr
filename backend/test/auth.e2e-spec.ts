import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { Controller, Get, Param } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { Scoped } from "../src/common/decorators/scoped.decorator.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { REFRESH_COOKIE } from "../src/modules/auth/auth.types.js";
import { hashPassword } from "../src/modules/auth/password.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const LOCK_AFTER = 3;
// Above LOCK_AFTER, so one address alone can never lock a name everywhere.
const NAME_MISSES = 5;
// Documentation addresses (RFC 5737), sent as Traefik would in X-Forwarded-For.
const STRANGER = "203.0.113.7";
const OWNER = "198.51.100.9";
const ELSEWHERE = "192.0.2.44";

// A route that exists only in this suite, so the scope guard is tried on real Device rows before E16-T6 adds its own.
@Controller("probe/devices")
class ProbeController {
  @Get(":deviceId")
  @Scoped("device", "deviceId")
  one(@Param("deviceId") deviceId: string): { deviceId: string } {
    return { deviceId };
  }
}

interface Account {
  id: string;
  email: string;
  token: string;
}

function refreshCookie(res: request.Response): string | undefined {
  const raw = res.headers["set-cookie"] as unknown as string[] | undefined;
  return raw?.find((line) => line.startsWith(`${REFRESH_COOKIE}=`) && !line.startsWith(`${REFRESH_COOKIE}=;`));
}

describe("sign-in, roles and scope (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  const run = randomUUID().slice(0, 8);
  const accounts = {} as Record<"admin" | "engineer" | "user" | "stranger", Account>;
  const devices = { own: `sr-own-${run}`, other: `sr-other-${run}` };

  const login = (email: string, password = PASSWORD, from?: string) => {
    const call = request(app.getHttpServer()).post("/api/auth/login");
    return (from ? call.set("X-Forwarded-For", from) : call).send({ login: email, password });
  };
  const as = (who: keyof typeof accounts) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${accounts[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${accounts[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(path).set("Authorization", `Bearer ${accounts[who].token}`),
  });

  before(async () => {
    process.env.LOGIN_LOCK_AFTER = String(LOCK_AFTER);
    process.env.LOGIN_NAME_MISSES = String(NAME_MISSES);
    process.env.TRUST_PROXY_HOPS = "1";
    void validateEnv();
    // ConfigModule reads the environment when app.module loads, so it loads after the values above are set.
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule], controllers: [ProbeController] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    const hash = await hashPassword(PASSWORD);
    const roles: Record<keyof typeof accounts, Role> = { admin: "ADMIN", engineer: "ENGINEER", user: "USER", stranger: "USER" };
    for (const [who, role] of Object.entries(roles) as [keyof typeof accounts, Role][]) {
      const email = `${who}-${run}@test.local`;
      const user = await db.user.create({ data: { email, name: who, role, passwordHash: hash } });
      const res = await login(email);
      assert.equal(res.status, 200, res.text);
      accounts[who] = { id: user.id, email, token: res.body.accessToken as string };
    }
    await db.device.create({ data: { deviceId: devices.own, ownerId: accounts.user.id } });
    await db.device.create({ data: { deviceId: devices.other, ownerId: accounts.stranger.id } });
  });

  after(async () => {
    const ids = Object.values(accounts).map((one) => one.id);
    await db.device.deleteMany({ where: { deviceId: { in: Object.values(devices) } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: ids } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("signs in with a refresh cookie only the auth routes see, httpOnly and strict", async () => {
    const res = await login(accounts.engineer.email.toUpperCase());
    assert.equal(res.status, 200);
    assert.equal(res.body.user.role, "ENGINEER");
    const cookie = refreshCookie(res) ?? "";
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Path=\/api\/auth/);
    assert.match(cookie, /SameSite=Strict/);
  });

  it("answers a wrong password and an unknown email alike", async () => {
    const wrong = await login(accounts.engineer.email, "khong-phai-mat-khau");
    const unknown = await login(`nobody-${run}@test.local`);
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.body.message, "CREDENTIALS_REJECTED");
    assert.equal(unknown.body.message, "CREDENTIALS_REJECTED");
  });

  it("locks a name at the address that missed LOGIN_LOCK_AFTER times, even against the right password, and nowhere else", async () => {
    const email = `locked-${run}@test.local`;
    const user = await db.user.create({ data: { email, name: "locked", role: "USER", passwordHash: await hashPassword(PASSWORD) } });
    try {
      for (let miss = 0; miss < LOCK_AFTER; miss += 1) {
        assert.equal((await login(email, "sai-mat-khau-roi", STRANGER)).status, 401);
      }
      const there = await login(email, PASSWORD, STRANGER);
      assert.deepEqual([there.status, there.body.message], [429, "AUTH_LOCKED"]);
      assert.equal((await login(email, PASSWORD, OWNER)).status, 200, "a stranger cannot lock the owner out from another machine");
      assert.equal(await db.auditLog.count({ where: { action: "user.locked", subjectId: user.id } }), 0, "a lock on one address alarms nobody");
    } finally {
      await db.auditLog.deleteMany({ where: { subjectId: user.id } });
      await db.user.delete({ where: { id: user.id } });
    }
  });

  it("locks a name everywhere after LOGIN_NAME_MISSES from every address together, and logs that lock", async () => {
    const email = `spread-${run}@test.local`;
    const user = await db.user.create({ data: { email, name: "spread", role: "USER", passwordHash: await hashPassword(PASSWORD) } });
    try {
      const misses = [...Array<string>(LOCK_AFTER).fill(STRANGER), ...Array<string>(NAME_MISSES - LOCK_AFTER).fill(OWNER)];
      for (const from of misses) {
        assert.equal((await login(email, "sai-mat-khau-roi", from)).status, 401);
      }
      const elsewhere = await login(email, PASSWORD, ELSEWHERE);
      assert.deepEqual([elsewhere.status, elsewhere.body.message], [429, "AUTH_LOCKED"]);
      assert.equal(await db.auditLog.count({ where: { action: "user.locked", subjectId: user.id } }), 1);
    } finally {
      await db.auditLog.deleteMany({ where: { subjectId: user.id } });
      await db.user.delete({ where: { id: user.id } });
    }
  });

  it("refuses a missing or forged token with its own code", async () => {
    const bare = await request(app.getHttpServer()).get("/api/auth/me");
    const forged = await request(app.getHttpServer()).get("/api/auth/me").set("Authorization", "Bearer x.y.z");
    assert.equal(bare.status, 401);
    assert.equal(bare.body.message, "UNAUTHENTICATED");
    assert.equal(forged.body.message, "TOKEN_INVALID");
  });

  it("opens each route group to its roles only", async () => {
    const expected: [string, keyof typeof accounts, number][] = [
      ["/api/users", "admin", 200],
      ["/api/users", "engineer", 403],
      ["/api/users", "user", 403],
      ["/api/audit", "admin", 200],
      ["/api/audit", "engineer", 403],
      ["/api/audit", "user", 403],
      ["/api/auth/me", "admin", 200],
      ["/api/auth/me", "engineer", 200],
      ["/api/auth/me", "user", 200],
    ];
    for (const [path, who, status] of expected) {
      const res = await as(who).get(path);
      assert.equal(res.status, status, `${who} on ${path}`);
      if (status === 403) {
        assert.equal(res.body.message, "FORBIDDEN_ROLE");
      }
    }
    assert.equal((await as("engineer").post("/api/auth/docs-pass")).status, 403);
    assert.equal((await as("admin").post("/api/auth/docs-pass")).status, 201);
  });

  it("holds USER to their own boards and answers another's as missing", async () => {
    assert.equal((await as("user").get(`/api/probe/devices/${devices.own}`)).status, 200);
    const other = await as("user").get(`/api/probe/devices/${devices.other}`);
    assert.equal(other.status, 404);
    assert.equal(other.body.message, "DEVICE_NOT_FOUND");
    assert.equal((await as("user").get(`/api/probe/devices/sr-none-${run}`)).body.message, "DEVICE_NOT_FOUND");
    assert.equal((await as("engineer").get(`/api/probe/devices/${devices.other}`)).status, 200);
  });

  it("rotates the refresh cookie and closes the session when an old one comes back", async () => {
    const first = refreshCookie(await login(accounts.stranger.email)) ?? "";
    const turned = await request(app.getHttpServer()).post("/api/auth/refresh").set("Cookie", first.split(";")[0] ?? "");
    assert.equal(turned.status, 200);
    const second = refreshCookie(turned) ?? "";
    assert.notEqual(second.split(";")[0], first.split(";")[0]);
    const replay = await request(app.getHttpServer()).post("/api/auth/refresh").set("Cookie", first.split(";")[0] ?? "");
    assert.equal(replay.status, 401);
    assert.equal(replay.body.message, "REFRESH_REPLAYED");
    const after = await request(app.getHttpServer()).post("/api/auth/refresh").set("Cookie", second.split(";")[0] ?? "");
    assert.equal(after.body.message, "SESSION_CLOSED");
    assert.equal((await request(app.getHttpServer()).post("/api/auth/refresh")).status, 204);
  });

  it("ends a token at once when ADMIN changes its holder's role, and logs from and to", async () => {
    const victim = await login(accounts.engineer.email);
    const token = victim.body.accessToken as string;
    const phoneless = await as("admin").patch(`/api/users/${accounts.engineer.id}`).send({ role: "USER" });
    assert.deepEqual(phoneless.body.fields, ["phone"], "an end user needs a phone to sign in with");
    const phone = `09${String(randomInt(1e8)).padStart(8, "0")}`;
    const changed = await as("admin").patch(`/api/users/${accounts.engineer.id}`).send({ role: "USER", phone });
    assert.equal(changed.status, 200, changed.text);
    const res = await request(app.getHttpServer()).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 401);
    assert.equal(res.body.message, "SESSION_CLOSED");
    const row = await db.auditLog.findFirst({ where: { action: "user.update", subjectId: accounts.engineer.id } });
    assert.deepEqual(row?.meta, { role: { from: "ENGINEER", to: "USER" }, phone: { from: null, to: phone } });
    assert.equal(row?.actorId, accounts.admin.id);
    await as("admin").patch(`/api/users/${accounts.engineer.id}`).send({ role: "ENGINEER" });
    accounts.engineer.token = (await login(accounts.engineer.email)).body.accessToken as string;
  });

  it("signs one browser out and leaves a route row in the audit log", async () => {
    const own = (await login(accounts.user.email)).body.accessToken as string;
    const out = await request(app.getHttpServer()).post("/api/auth/logout").set("Authorization", `Bearer ${own}`);
    assert.equal(out.status, 204);
    const again = await request(app.getHttpServer()).get("/api/auth/me").set("Authorization", `Bearer ${own}`);
    assert.equal(again.body.message, "SESSION_CLOSED");
    assert.equal((await as("user").get("/api/auth/me")).status, 200);
    const rows = await db.auditLog.count({ where: { action: "route.write", actorId: accounts.user.id, subjectId: "/api/auth/logout" } });
    assert.ok(rows >= 1);
  });

  it("changes one's own password only against the current one, and signs every browser out, this one too", async () => {
    const first = await login(accounts.stranger.email);
    const second = await login(accounts.stranger.email);
    const token = first.body.accessToken as string;
    const call = () => request(app.getHttpServer()).post("/api/auth/password").set("Authorization", `Bearer ${token}`);
    const wrong = await call().send({ current: "khong-phai-mat-khau", next: "mat-khau-moi-dai-hon" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.message, "CREDENTIALS_REJECTED");
    const changed = await call().send({ current: PASSWORD, next: "mat-khau-moi-dai-hon" });
    assert.equal(changed.status, 204);
    assert.match(String(changed.headers["set-cookie"]), new RegExp(`${REFRESH_COOKIE}=;`));
    for (const old of [token, second.body.accessToken as string]) {
      const res = await request(app.getHttpServer()).get("/api/auth/me").set("Authorization", `Bearer ${old}`);
      assert.equal(res.body.message, "SESSION_CLOSED");
    }
    assert.equal((await login(accounts.stranger.email)).status, 401);
    assert.equal((await login(accounts.stranger.email, "mat-khau-moi-dai-hon")).status, 200);
    assert.equal(await db.auditLog.count({ where: { action: "auth.password", subjectId: accounts.stranger.id } }), 1);
  });

  it("opens an account and records who opened it; a taken email is a conflict", async () => {
    const email = `opened-${run}@test.local`;
    const phone = `09${String(randomInt(1e8)).padStart(8, "0")}`;
    const made = await as("admin").post("/api/users").send({ email, phone, name: "Người dùng", role: "USER", password: PASSWORD });
    assert.equal(made.status, 201, made.text);
    try {
      const row = await db.auditLog.findFirst({ where: { action: "user.create", subjectId: made.body.id as string } });
      assert.equal(row?.actorId, accounts.admin.id);
      const twice = await as("admin").post("/api/users").send({ email, phone: `08${phone.slice(2)}`, name: "Lần hai", role: "USER", password: PASSWORD });
      assert.equal(twice.status, 409);
      assert.equal(twice.body.message, "EMAIL_TAKEN");
    } finally {
      await db.auditLog.deleteMany({ where: { subjectId: made.body.id as string } });
      await db.user.delete({ where: { id: made.body.id as string } });
    }
  });
});
