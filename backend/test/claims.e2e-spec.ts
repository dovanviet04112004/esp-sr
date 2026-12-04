import assert from "node:assert/strict";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import { validateEnv, type Env } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { RedisService } from "../src/database/redis.service.js";
import { REFRESH_COOKIE } from "../src/modules/auth/auth.types.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const CODE = /\/claim\?code=([A-Za-z0-9_-]{43})$/;
const LOOPBACK = ["::ffff:127.0.0.1", "127.0.0.1", "::1"];

type Who = "admin" | "engineer" | "buyer" | "other";
interface Offer {
  state: "OFFERED" | "OWNED";
  url?: string;
  expiresInS?: number;
}

describe("claiming a board through a one-use link (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let redis: RedisService;
  let mqtt: MqttService;
  let env: Env;
  const run = randomUUID().slice(0, 8);
  const boards = {
    asks: `sr-t35a-${run}`,
    owned: `sr-t35b-${run}`,
    staff: `sr-t35c-${run}`,
    race: `sr-t35d-${run}`,
    second: `sr-t35e-${run}`,
  };
  const users = {} as Record<Who, { id: string; token: string }>;
  const offers: { deviceId: string; payload: Offer }[] = [];
  const signUpEmail = `nguoi.mua-${run}@test.local`;
  const signUpPhone = `09${String(randomInt(1e8)).padStart(8, "0")}`;
  const otherPhone = `03${String(randomInt(1e8)).padStart(8, "0")}`;

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const anyone = (path: string) => request(app.getHttpServer()).post(path);
  const ask = (deviceId: string, retained = false) =>
    mqtt.ingest(`sr/${deviceId}/up/claim`, Buffer.from(JSON.stringify({ deviceId })), retained);
  const codeOf = (url: string | undefined) => {
    const match = CODE.exec(url ?? "");
    assert.ok(match, `a claim url: ${url}`);
    return match[1]!;
  };
  const staffLink = async (deviceId: string) => {
    const res = await as("engineer").post("/api/claims/link").send({ deviceId });
    assert.equal(res.status, 201, res.text);
    return codeOf(res.body.url as string);
  };

  before(async () => {
    env = validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    redis = app.get(RedisService);
    mqtt = app.get(MqttService);
    mqtt.send = async (topic, deviceId, payload) => {
      if (topic === "claim_offer") {
        offers.push({ deviceId, payload: payload as Offer });
      }
    };
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { admin: "ADMIN", engineer: "ENGINEER", buyer: "USER", other: "USER" };
    for (const [who, role] of Object.entries(roles) as [Who, Role][]) {
      const email = `${who}-t35-${run}@test.local`;
      const user = await db.user.create({ data: { email, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    await db.device.create({ data: { deviceId: boards.owned, status: "ACTIVE", ownerId: users.other.id } });
    await db.device.createMany({ data: [boards.staff, boards.race, boards.second].map((deviceId) => ({ deviceId })) });
  });

  after(async () => {
    const made = await db.user.findMany({ where: { OR: [{ email: signUpEmail }, { phone: { in: [signUpPhone, otherPhone] } }] }, select: { id: true } });
    const ids = [...Object.values(users).map((one) => one.id), ...made.map((one) => one.id)];
    const deviceIds = Object.values(boards);
    await redis.quick(async (client) => {
      for (const deviceId of deviceIds) {
        const hash = await client.get(`claim:device:${deviceId}`);
        await client.del(`claim:device:${deviceId}`, `claim:asked:${deviceId}`, ...(hash ? [`claim:code:${hash}`] : []));
      }
      await client.del(...LOOPBACK.map((ip) => `claim:address:${ip}`));
    });
    await db.device.deleteMany({ where: { deviceId: { in: deviceIds } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: [...ids, ...deviceIds] } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("answers a board that asks with a link of CLAIM_CODE_MINUTES, once per burst, and files the board as waiting", async () => {
    assert.equal(await ask(boards.asks), true);
    assert.equal(await ask(boards.asks), true);
    assert.equal(await ask(boards.asks, true), true);
    const answers = offers.filter((one) => one.deviceId === boards.asks);
    assert.equal(answers.length, 1, "a burst of asks and a kept copy get one answer");
    assert.equal(answers[0]!.payload.state, "OFFERED");
    assert.equal(answers[0]!.payload.expiresInS, env.CLAIM_CODE_MINUTES * 60);
    assert.ok(answers[0]!.payload.url!.startsWith(`${env.WEB_PUBLIC_URL}/claim?code=`));
    const device = await db.device.findUniqueOrThrow({ where: { deviceId: boards.asks } });
    assert.equal(device.status, "PENDING");
    assert.equal(device.ownerId, null);
    const hash = await redis.quick((client) => client.get(`claim:device:${boards.asks}`));
    assert.equal(hash, createHash("sha256").update(codeOf(answers[0]!.payload.url)).digest("hex"), "only the code's sha256 is kept");
  });

  it("tells a board that already has an owner so", async () => {
    await ask(boards.owned);
    assert.deepEqual(offers.find((one) => one.deviceId === boards.owned)?.payload, { state: "OWNED" });
  });

  it("shows the board behind a live link and answers every bad link alike", async () => {
    const code = codeOf(offers.find((one) => one.deviceId === boards.asks)?.payload.url);
    const seen = await anyone("/api/claims/look").send({ code });
    assert.equal(seen.status, 200, seen.text);
    assert.equal(seen.body.deviceId, boards.asks);
    const unknown = await anyone("/api/claims/look").send({ code: "A".repeat(43) });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.message, "CLAIM_INVALID");
    assert.equal((await anyone("/api/claims/look").send({ code: "short" })).status, 400);
  });

  it("opens an account behind the link and gives it the board; the link then is spent", async () => {
    const code = codeOf(offers.find((one) => one.deviceId === boards.asks)?.payload.url);
    const noPhone = await anyone("/api/claims/sign-up").send({ code, email: signUpEmail, name: "Người mua", password: PASSWORD });
    assert.equal(noPhone.status, 400);
    assert.deepEqual(noPhone.body.fields, ["phone"], "an end user always leaves a phone");
    const taken = await anyone("/api/claims/sign-up").send({ code, phone: otherPhone, email: `admin-t35-${run}@test.local`, name: "Người mua", password: PASSWORD });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.message, "EMAIL_TAKEN");
    assert.equal(await db.user.count({ where: { phone: otherPhone } }), 0, "a refused sign-up leaves no account behind");
    const res = await anyone("/api/claims/sign-up").send({
      code,
      phone: `${signUpPhone.slice(0, 4)}.${signUpPhone.slice(4, 7)}.${signUpPhone.slice(7)}`,
      email: signUpEmail.toUpperCase(),
      provinceCode: "82",
      wardCode: "28468",
      addressLine: "Ấp 3",
      name: " Người mua ",
      password: PASSWORD,
    });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.deviceId, boards.asks);
    assert.equal(res.body.user.email, signUpEmail);
    assert.equal(res.body.user.phone, signUpPhone);
    assert.equal(res.body.user.address, "Ấp 3, Xã Tân Phú, Tỉnh Đồng Tháp");
    assert.equal(res.body.user.role, "USER");
    assert.ok(String(res.headers["set-cookie"] ?? "").includes(`${REFRESH_COOKIE}=`), "signed in like a login");
    const device = await db.device.findUniqueOrThrow({ where: { deviceId: boards.asks } });
    assert.equal(device.status, "ACTIVE");
    assert.equal(device.ownerId, res.body.user.id);
    const mine = await request(app.getHttpServer()).get("/api/devices").set("Authorization", `Bearer ${res.body.accessToken as string}`);
    assert.deepEqual((mine.body.rows as { deviceId: string }[]).map((one) => one.deviceId), [boards.asks]);
    const again = await anyone("/api/claims/sign-up").send({ code, phone: otherPhone, name: "Lần hai", password: PASSWORD });
    assert.equal(again.body.message, "CLAIM_INVALID", "a link works once");
    assert.equal((await anyone("/api/claims/look").send({ code })).status, 404);
    assert.equal(await db.auditLog.count({ where: { action: "device.claim", subjectId: boards.asks } }), 1);
  });

  it("takes a second board into the same account by signing in with the phone", async () => {
    const code = await staffLink(boards.second);
    const signed = await anyone("/api/auth/login").send({ login: `+84 ${signUpPhone.slice(1)}`, password: PASSWORD });
    assert.equal(signed.status, 200, signed.text);
    const res = await anyone("/api/claims/take").set("Authorization", `Bearer ${signed.body.accessToken as string}`).send({ code });
    assert.equal(res.status, 200, res.text);
    const owner = await db.user.findUniqueOrThrow({ where: { phone: signUpPhone }, include: { devices: { select: { deviceId: true } } } });
    assert.deepEqual(owner.devices.map((one) => one.deviceId).sort(), [boards.asks, boards.second].sort());
  });

  it("lets staff make a link for a board with no owner, and a new link replaces the old", async () => {
    assert.equal((await as("buyer").post("/api/claims/link").send({ deviceId: boards.staff })).status, 403);
    const owned = await as("engineer").post("/api/claims/link").send({ deviceId: boards.owned });
    assert.equal(owned.status, 409);
    assert.equal(owned.body.message, "DEVICE_OWNED");
    const first = await staffLink(boards.staff);
    const second = await staffLink(boards.staff);
    assert.equal((await anyone("/api/claims/look").send({ code: first })).status, 404, "the older link died");
    assert.equal((await anyone("/api/claims/look").send({ code: second })).status, 200);
    await redis.quick((client) => client.pexpire(`claim:code:${createHash("sha256").update(second).digest("hex")}`, 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await anyone("/api/claims/look").send({ code: second })).status, 404, "a link past its time is dead");
    assert.equal(await db.auditLog.count({ where: { action: "device.claim_link", subjectId: boards.staff } }), 2);
  });

  it("gives the board to a signed-in USER only, and staff cannot spend a link", async () => {
    const code = await staffLink(boards.staff);
    const staff = await as("admin").post("/api/claims/take").send({ code });
    assert.equal(staff.status, 403);
    const res = await as("buyer").post("/api/claims/take").send({ code });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.deviceId, boards.staff);
    const device = await db.device.findUniqueOrThrow({ where: { deviceId: boards.staff } });
    assert.equal(device.ownerId, users.buyer.id);
    assert.equal(device.status, "ACTIVE");
  });

  it("gives the board to one of two people pressing at once", async () => {
    const code = await staffLink(boards.race);
    const answers = await Promise.all([as("buyer").post("/api/claims/take").send({ code }), as("other").post("/api/claims/take").send({ code })]);
    assert.deepEqual(answers.map((one) => one.status).sort(), [200, 404]);
    const device = await db.device.findUniqueOrThrow({ where: { deviceId: boards.race } });
    const winner = answers.find((one) => one.status === 200) === answers[0] ? users.buyer.id : users.other.id;
    assert.equal(device.ownerId, winner);
  });

  it("spends a link that keeps meeting taken names, and turns away an address that keeps presenting bad links", async () => {
    await db.device.update({ where: { deviceId: boards.race }, data: { ownerId: null, status: "PENDING" } });
    const code = await staffLink(boards.race);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const res = await anyone("/api/claims/sign-up").send({ code, phone: signUpPhone, name: "Trùng", password: PASSWORD });
      assert.equal(res.body.message, "PHONE_TAKEN");
    }
    assert.equal((await anyone("/api/claims/look").send({ code })).status, 404, "five taken names spend the link");
    let answer = 404;
    for (let attempt = 0; attempt <= env.LOGIN_IP_MISSES && answer === 404; attempt += 1) {
      answer = (await anyone("/api/claims/look").send({ code: "B".repeat(43) })).status;
    }
    assert.equal(answer, 429, `turned away within LOGIN_IP_MISSES (${env.LOGIN_IP_MISSES}) bad links`);
    const refused = await anyone("/api/claims/look").send({ code: "B".repeat(43) });
    assert.equal(refused.body.message, "RATE_LIMITED");
  });
});
