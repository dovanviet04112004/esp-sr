import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const MS_PER_DAY = 86_400_000;

type Who = "admin" | "engineer";

describe("accounts and the audit trail as lists (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let zone = "";
  const run = randomUUID().slice(0, 8);
  const board = `sr-t34-${run}`;
  const users = {} as Record<Who, { id: string; token: string }>;
  const made: string[] = [];
  const thing = `thing-${run}`;

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const mobile = () => `09${String(randomInt(1e8)).padStart(8, "0")}`;
  const opened = async (body: object) => {
    const res = await as("admin").post("/api/users").send({ name: `Nông dân ${run}`, password: PASSWORD, ...body });
    if (res.status === 201) {
      made.push(res.body.id as string);
    }
    return res;
  };
  const emails = async (query: string) =>
    ((await as("admin").get(`/api/users?${query}`)).body.rows as { email: string }[]).map((one) => one.email);
  const dayOf = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  const account = async (name: string, role: Role, active = true) => {
    const email = `${name.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, ".").toLowerCase()}-${run}@test.local`;
    const user = await db.user.create({ data: { email, name: `${name} ${run}`, role, active, passwordHash: await hashPassword(PASSWORD) } });
    made.push(user.id);
    return { id: user.id, email };
  };

  before(async () => {
    zone = validateEnv().APP_TIMEZONE;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    for (const [who, role] of [["admin", "ADMIN"], ["engineer", "ENGINEER"]] as [Who, Role][]) {
      const one = await account(who === "admin" ? "Quản Trị" : "Nguyễn Kỹ Sư", role);
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: one.email, password: PASSWORD });
      users[who] = { id: one.id, token: res.body.accessToken as string };
    }
  });

  after(async () => {
    await db.device.deleteMany({ where: { deviceId: board } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: made } }, { subjectId: { in: [...made, thing] } }] } });
    await db.user.deleteMany({ where: { id: { in: made } } });
    await app.close();
  });

  it("finds an account by its name without marks, filters by role and state, and pages without repeating", async () => {
    const locked = await account("Trần Người Dùng", "USER", false);
    assert.deepEqual(await emails(`search=${encodeURIComponent(`ky su ${run}`)}`), [`nguyen.ky.su-${run}@test.local`]);
    assert.deepEqual(await emails(`search=${encodeURIComponent(`%${run}`)}`), [], "a typed % matches only itself");
    assert.deepEqual(await emails(`search=${run}&role=USER&state=locked`), [locked.email]);
    assert.deepEqual(await emails(`search=${run}&role=USER&state=active`), []);
    const first = await as("admin").get(`/api/users?search=${run}&take=2`);
    const second = await as("admin").get(`/api/users?search=${run}&take=2&skip=2`);
    assert.equal(first.body.total, 3);
    assert.equal(first.body.totalIsExact, true);
    const seen = [...first.body.rows, ...second.body.rows].map((one: { email: string }) => one.email);
    assert.equal(new Set(seen).size, 3);
    assert.equal(seen.at(-1), locked.email, "open accounts come before a locked one");
  });

  it("counts accounts by role and by state, and says how many boards each owns", async () => {
    const counts = (await as("admin").get("/api/users/counts")).body as Record<string, number>;
    assert.equal(counts.all, (counts.ADMIN ?? 0) + (counts.ENGINEER ?? 0) + (counts.USER ?? 0));
    assert.equal(counts.all, (counts.active ?? 0) + (counts.locked ?? 0));
    assert.ok((counts.locked ?? 0) >= 1);
    await db.device.create({ data: { deviceId: board, status: "ACTIVE", ownerId: users.engineer.id } });
    const row = (await as("admin").get(`/api/users?search=${encodeURIComponent(`ky su ${run}`)}`)).body.rows[0] as { deviceCount: number };
    assert.equal(row.deviceCount, 1);
  });

  it("reads the trail by who, what, which thing and day, and names the thing", async () => {
    const renamed = await as("admin").patch(`/api/users/${users.engineer.id}`).send({ name: `Kỹ Sư Hai ${run}` });
    assert.equal(renamed.status, 200, renamed.text);
    const today = dayOf(new Date());
    const about = `actorId=${users.admin.id}&subjectType=user&subjectId=${users.engineer.id}`;
    const query = `${about}&action=user.update`;
    const hit = await as("admin").get(`/api/audit?${query}&from=${today}&to=${today}`);
    assert.equal(hit.status, 200, hit.text);
    assert.equal(hit.body.total, 1);
    const row = hit.body.rows[0] as { subjectName: string; actor: { id: string }; meta: { name: { to: string } } };
    assert.equal(row.subjectName, `nguyen.ky.su-${run}@test.local`);
    assert.equal(row.actor.id, users.admin.id);
    assert.equal(row.meta.name.to, `Kỹ Sư Hai ${run}`);
    const yesterday = dayOf(new Date(Date.now() - MS_PER_DAY));
    assert.equal((await as("admin").get(`/api/audit?${query}&to=${yesterday}`)).body.total, 0, "a day before it leaves the row out");
    assert.equal((await as("admin").get(`/api/audit?${about}&action=user.create`)).body.total, 0);
  });

  it("pages the trail by cursor, newest first, without repeating a row", async () => {
    const now = Date.now();
    for (const ago of [2, 1, 0]) {
      await db.auditLog.create({
        data: { actorId: users.admin.id, action: "device.update", subjectType: "device", subjectId: thing, ts: new Date(now - ago * 1000) },
      });
    }
    const first = await as("admin").get(`/api/audit?subjectId=${thing}&take=2`);
    assert.equal(first.body.total, 3);
    assert.equal(first.body.rows.length, 2);
    assert.ok(first.body.next);
    const second = await as("admin").get(`/api/audit?subjectId=${thing}&take=2&cursor=${first.body.next as string}`);
    assert.equal(second.body.rows.length, 1);
    assert.equal(second.body.next, null);
    const ids = [...first.body.rows, ...second.body.rows].map((one: { id: string }) => BigInt(one.id));
    assert.equal(new Set(ids).size, 3);
    assert.deepEqual(ids, [...ids].sort((a, b) => (a > b ? -1 : 1)));
    assert.equal((await as("admin").get(`/api/audit?subjectId=${thing}&cursor=not-a-cursor`)).body.message, "CURSOR_INVALID");
  });

  it("names a thing since deleted by the name its own entry kept", async () => {
    await db.auditLog.create({
      data: { actorId: users.admin.id, action: "command_set.delete", subjectType: "command_set", subjectId: thing, meta: { name: `Bộ đã xoá ${run}` } },
    });
    const res = await as("admin").get(`/api/audit?subjectId=${thing}&action=command_set.delete`);
    assert.equal(res.body.rows[0].subjectName, `Bộ đã xoá ${run}`);
  });

  it("keeps a phone on every end user, an email only where given, and refuses an account nobody can sign in to", async () => {
    const noPhone = await opened({ role: "USER", email: `khong-so-${run}@test.local` });
    assert.equal(noPhone.status, 400);
    assert.deepEqual(noPhone.body.fields, ["phone"]);
    const nothing = await opened({ role: "ENGINEER" });
    assert.deepEqual(nothing.body.fields, ["email", "phone"]);
    const phone = mobile();
    const typed = `+84 ${phone.slice(1, 4)} ${phone.slice(4, 7)} ${phone.slice(7)}`;
    const elsewhere = await opened({ role: "USER", phone: typed, provinceCode: "79", wardCode: "28468" });
    assert.deepEqual(elsewhere.body.fields, ["wardCode"], "a ward of another province is refused");
    const lineOnly = await opened({ role: "USER", phone: typed, addressLine: "Ấp 3" });
    assert.deepEqual(lineOnly.body.fields, ["provinceCode", "wardCode"], "a line alone is no address");
    const farmer = await opened({ role: "USER", phone: typed, email: "", provinceCode: "82", wardCode: "28468", addressLine: "  Ấp 3  " });
    assert.equal(farmer.status, 201, farmer.text);
    assert.equal(farmer.body.phone, phone, "+84 and blanks fold into the stored spelling");
    assert.equal(farmer.body.email, null);
    assert.equal(farmer.body.address, "Ấp 3, Xã Tân Phú, Tỉnh Đồng Tháp", "the address is named from the catalogue");
    const twice = await opened({ role: "USER", phone });
    assert.equal(twice.status, 409);
    assert.equal(twice.body.message, "PHONE_TAKEN");
    const found = await as("admin").get(`/api/users?search=${encodeURIComponent(`${phone.slice(0, 4)} ${phone.slice(4, 7)}`)}`);
    assert.deepEqual((found.body.rows as { id: string }[]).map((one) => one.id), [farmer.body.id]);
    const cleared = await as("admin").patch(`/api/users/${farmer.body.id as string}`).send({ phone: null });
    assert.equal(cleared.status, 400);
    assert.deepEqual(cleared.body.fields, ["phone"], "an end user cannot lose the phone they sign in with");
  });

  it("signs an end user in by phone and lets them change their own contact, keeping the address out of the trail", async () => {
    const phone = mobile();
    const farmer = await opened({ role: "USER", phone });
    const signed = await request(app.getHttpServer()).post("/api/auth/login").send({ login: `+84${phone.slice(1)}`, password: PASSWORD });
    assert.equal(signed.status, 200, signed.text);
    assert.equal(signed.body.user.phone, phone);
    const token = signed.body.accessToken as string;
    const own = await request(app.getHttpServer())
      .patch("/api/users/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ provinceCode: "82", wardCode: "28468", addressLine: "Ấp 5", email: `nong.dan-${run}@test.local` });
    assert.equal(own.status, 200, own.text);
    assert.equal(own.body.address, "Ấp 5, Xã Tân Phú, Tỉnh Đồng Tháp");
    const row = await db.auditLog.findFirst({ where: { action: "user.update", subjectId: farmer.body.id as string } });
    assert.equal(row?.actorId, farmer.body.id);
    assert.deepEqual((row?.meta as { address: unknown }).address, { from: null, to: "•••" });
    const byEmail = await request(app.getHttpServer()).post("/api/auth/login").send({ login: `NONG.DAN-${run}@test.local`, password: PASSWORD });
    assert.equal(byEmail.status, 200, "an email added later signs in too");
    const role = await request(app.getHttpServer()).patch("/api/users/me").set("Authorization", `Bearer ${token}`).send({ role: "ADMIN" });
    assert.equal(role.status, 400, "a role is not one's own to change");
  });

  it("lists what the trail can hold, and keeps accounts and the trail to ADMIN", async () => {
    const vocabulary = (await as("admin").get("/api/audit/vocabulary")).body as { actions: string[]; subjects: string[] };
    assert.ok(vocabulary.actions.includes("command_set.send"));
    assert.ok(vocabulary.subjects.includes("device"));
    for (const path of ["/api/users", "/api/users/counts", "/api/audit", "/api/audit/vocabulary"]) {
      assert.equal((await as("engineer").get(path)).status, 403, path);
    }
  });
});
