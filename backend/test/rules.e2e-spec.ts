import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { CAPTURE_STORED } from "../src/modules/captures/capture-intake.service.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";
import { RuleEngine } from "../src/modules/rules/rule-engine.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const MS_PER_MIN = 60_000;

type Who = "admin" | "engineer" | "owner" | "other";

describe("reminder rules and the notifications they send (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let engine: RuleEngine;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const mine = `sr-t20a-${run}`;
  const theirs = `sr-t20b-${run}`;
  const handed = `sr-t20h-${run}`;
  const users = {} as Record<Who, { id: string; token: string }>;
  const jobIds: string[] = [];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const rule = (who: Who, body: Record<string, unknown>) =>
    as(who).post("/api/rules").send({ name: `luật ${run}`, cooldownMin: 60, action: "NOTIFY", ...body });
  const toldOf = (ruleId: string) => db.notification.count({ where: { ruleId } });

  before(async () => {
    void validateEnv();
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    engine = app.get(RuleEngine);
    mqtt = app.get(MqttService);
    const hash = await hashPassword(PASSWORD);
    const roles: [Who, Role][] = [["admin", "ADMIN"], ["engineer", "ENGINEER"], ["owner", "USER"], ["other", "USER"]];
    for (const [who, role] of roles) {
      const email = `${who}-t20-${run}@test.local`;
      const phone = role === "USER" ? `08${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
    await db.device.create({ data: { deviceId: mine, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.owner.id } });
    await db.device.create({ data: { deviceId: theirs, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.other.id } });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.rule.deleteMany({ where: { createdById: { in: ids } } });
    await db.job.deleteMany({ where: { id: { in: jobIds } } });
    await db.sensorReading.deleteMany({ where: { deviceId: { in: [mine, theirs, handed] } } });
    await db.deviceSnapshot.deleteMany({ where: { deviceId: { in: [mine, theirs, handed] } } });
    await db.capture.deleteMany({ where: { deviceId: { in: [mine, theirs, handed] } } });
    await db.device.deleteMany({ where: { deviceId: { in: [mine, theirs, handed] } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("fires 'board offline 10 minutes' exactly once per cooldown", async () => {
    const made = await rule("engineer", { scope: "DEVICE", deviceId: mine, trigger: "DEVICE_OFFLINE", params: { minutes: 10 }, cooldownMin: 60 });
    assert.equal(made.status, 200, made.text);
    const now = new Date();
    await db.device.update({ where: { deviceId: mine }, data: { online: false, lastSeenAt: new Date(now.getTime() - 11 * MS_PER_MIN) } });
    await engine.sweep(now);
    assert.equal(await toldOf(made.body.id), 1);
    await engine.sweep(new Date(now.getTime() + MS_PER_MIN));
    await engine.sweep(new Date(now.getTime() + 30 * MS_PER_MIN));
    assert.equal(await toldOf(made.body.id), 1, "still offline, still within the cooldown");
    await engine.sweep(new Date(now.getTime() + 61 * MS_PER_MIN));
    assert.equal(await toldOf(made.body.id), 2, "once more after the cooldown");
    const told = await as("engineer").get("/api/notifications?tab=unread");
    assert.ok((told.body.rows as { rule: { id: string } }[]).some((one) => one.rule.id === made.body.id));
    await db.device.update({ where: { deviceId: mine }, data: { online: true, lastSeenAt: new Date() } });
  });

  it("lets only ADMIN set an order to a board", async () => {
    const order = { scope: "DEVICE", deviceId: mine, trigger: "TEMP_ABOVE", params: { celsius: 60 }, action: "CAPTURE" };
    const engineer = await rule("engineer", order);
    assert.equal(engineer.status, 403);
    assert.equal(engineer.body.message, "ACTION_NOT_ALLOWED");
    assert.equal((await rule("owner", order)).status, 403);
    assert.equal((await rule("admin", order)).status, 200);
    assert.equal((await rule("admin", { scope: "ALL", trigger: "JOB_FAILED", params: {}, action: "CAPTURE" })).body.message, "ACTION_NEEDS_BOARD");
  });

  it("keeps a USER's rules to their own boards and out of other people's sight", async () => {
    const all = await rule("owner", { scope: "ALL", trigger: "GPS_LOST", params: {} });
    assert.equal(all.status, 403);
    assert.equal(all.body.message, "SCOPE_NOT_ALLOWED");
    assert.equal((await rule("owner", { scope: "DEVICE", deviceId: theirs, trigger: "GPS_LOST", params: {} })).status, 404);
    const own = await rule("owner", { scope: "OWNER", ownerId: users.other.id, trigger: "GPS_LOST", params: {} });
    assert.equal(own.status, 200, own.text);
    assert.equal(own.body.owner.id, users.owner.id, "a USER's OWNER rule is always their own boards");
    assert.equal((await as("other").get(`/api/rules/${own.body.id}`)).status, 404);
    const listed = await as("owner").get("/api/rules");
    assert.ok((listed.body.rows as { createdBy: { id: string } }[]).every((one) => one.createdBy.id === users.owner.id));
    const bad = await rule("owner", { scope: "OWNER", trigger: "TEMP_ABOVE", params: { celsius: "hot" } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.message, "PARAMS_INVALID");
  });

  it("tells a rule's owner of a report over the threshold, a TODO waits for done, and nobody else reads it", async () => {
    const hot = await rule("owner", { scope: "DEVICE", deviceId: mine, trigger: "TEMP_ABOVE", params: { celsius: 40 }, action: "TODO", cooldownMin: 30 });
    assert.equal(hot.status, 200, hot.text);
    const report = (tempCE1: number) => ({
      deviceId: mine,
      boot: 1,
      uptimeS: 60,
      gps: { hasFix: true, latE7: 209737850, lonE7: 1058420670, satellites: 9, inView: 14, antennaOpen: false },
      ir: { active: false, hits: 0 },
      motion: { accelMg: [0, 0, 1000], gyroDpsE1: [0, 0, 0], tempCE1 },
    });
    await mqtt.ingest(`sr/${mine}/up/sensors`, Buffer.from(JSON.stringify(report(352))), false, new Date());
    assert.equal(await toldOf(hot.body.id), 0, "35.2 °C is under the threshold");
    await mqtt.ingest(`sr/${mine}/up/sensors`, Buffer.from(JSON.stringify(report(455))), false, new Date());
    await mqtt.ingest(`sr/${mine}/up/sensors`, Buffer.from(JSON.stringify(report(470))), false, new Date());
    assert.equal(await toldOf(hot.body.id), 1, "the second hot report falls within the cooldown");
    const todo = await as("owner").get("/api/notifications?tab=todo");
    const row = (todo.body.rows as { id: string; detail: { tempC: number }; device: { deviceId: string } }[]).find((one) => one.device?.deviceId === mine);
    assert.ok(row);
    assert.equal(row.detail.tempC, 45.5);
    assert.equal((await as("other").get("/api/notifications")).body.total, 0);
    assert.equal((await as("other").post(`/api/notifications/${row.id}/done`)).status, 404);
    const done = await as("owner").post(`/api/notifications/${row.id}/done`);
    assert.deepEqual([done.body.todo, done.body.unread], [0, 0]);
  });

  it("fires on a heartbeat short of RAM, and on a failed OTA once for one firmware", async () => {
    const ram = await rule("owner", { scope: "DEVICE", deviceId: mine, trigger: "RAM_LOW", params: { kib: 40 }, cooldownMin: 30 });
    assert.equal(ram.status, 200, ram.text);
    const beat = (minBytes: number) => ({
      deviceId: mine,
      fw: "0.1.2",
      uptimeS: 100,
      heapInternalFree: 90_000,
      heapInternalMin: minBytes,
      dmaOverflows: 0,
      framesDropped: 0,
      cleanDropped: 0,
      eventsDropped: 0,
    });
    await mqtt.ingest(`sr/${mine}/up/heartbeat`, Buffer.from(JSON.stringify(beat(60 * 1024))), false, new Date());
    assert.equal(await toldOf(ram.body.id), 0);
    await mqtt.ingest(`sr/${mine}/up/heartbeat`, Buffer.from(JSON.stringify(beat(30 * 1024))), false, new Date());
    assert.equal(await toldOf(ram.body.id), 1);
    const ota = await rule("engineer", { scope: "DEVICE", deviceId: mine, trigger: "OTA_FAILED", params: {}, cooldownMin: 1 });
    const status = (fw: string, lastOtaResult: string) => Buffer.from(JSON.stringify({ deviceId: mine, state: "ONLINE", fw, lastOtaResult }));
    await mqtt.ingest(`sr/${mine}/up/status`, status("0.1.2", "SHA256_MISMATCH"), false, new Date());
    await mqtt.ingest(`sr/${mine}/up/status`, status("0.1.2", "SHA256_MISMATCH"), false, new Date(Date.now() + 5 * MS_PER_MIN));
    assert.equal(await toldOf(ota.body.id), 1, "the same failure reported on the next start fires no more");
    await mqtt.ingest(`sr/${mine}/up/status`, status("0.1.3", "ROLLED_BACK"), false, new Date());
    assert.equal(await toldOf(ota.body.id), 2);
  });

  it("fires on a detection of the chosen class, and on a failed job once", async () => {
    const person = await rule("engineer", { scope: "OWNER", ownerId: users.owner.id, trigger: "DETECTION", params: { className: "person", minScore: 0.5 } });
    assert.equal(person.status, 200, person.text);
    const capture = await db.capture.create({
      data: {
        deviceId: mine,
        boot: 1n,
        captureSeq: BigInt(Date.now()),
        uptimeMs: 1n,
        mode: "PHOTO",
        clock: "RECEIVED",
        listedAt: new Date(),
        late: false,
        imageBytes: 0,
        noteBytes: 0,
        noteMs: 0,
        noteDropped: 0,
        receivedAt: new Date(),
        detections: { create: [{ name: "person", scorePermille: 812, x1: 1, y1: 1, x2: 9, y2: 9 }, { name: "dog", scorePermille: 990, x1: 1, y1: 1, x2: 9, y2: 9 }] },
      },
    });
    await app.get(EventEmitter2).emitAsync(CAPTURE_STORED, capture.id);
    assert.equal(await toldOf(person.body.id), 1);
    const failing = await rule("engineer", { scope: "ALL", trigger: "JOB_FAILED", params: {} });
    const job = await db.job.create({ data: { goal: "wake-train", group: "wake", status: "FAILED", finishedAt: new Date(Date.now() + 1000), reason: "FAILED" } });
    jobIds.push(job.id);
    await engine.sweep(new Date(Date.now() + 2000));
    await engine.sweep(new Date(Date.now() + 3 * 60 * MS_PER_MIN));
    // Other suites fail jobs of their own meanwhile, so only this job's notices count.
    const told = await db.notification.count({ where: { ruleId: failing.body.id, detail: { path: ["jobId"], equals: job.id } } });
    assert.equal(told, 1, "a failed job is told once, whatever the cooldown");
  });

  it("stops a USER's rule on a board once the board is someone else's", async () => {
    await db.device.create({ data: { deviceId: handed, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.owner.id } });
    const hot = await rule("owner", { scope: "DEVICE", deviceId: handed, trigger: "TEMP_ABOVE", params: { celsius: 40 }, action: "TODO", cooldownMin: 30 });
    assert.equal(hot.status, 200, hot.text);
    await db.device.update({ where: { deviceId: handed }, data: { ownerId: users.other.id } });
    const report = { deviceId: handed, boot: 1, uptimeS: 60, ir: { active: false, hits: 0 }, motion: { accelMg: [0, 0, 1000], gyroDpsE1: [0, 0, 0], tempCE1: 480 } };
    await mqtt.ingest(`sr/${handed}/up/sensors`, Buffer.from(JSON.stringify(report)), false, new Date());
    assert.equal(await toldOf(hot.body.id), 0, "the last owner hears nothing of the next owner's board");
  });
});
