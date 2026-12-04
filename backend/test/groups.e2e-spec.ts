import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";

type Who = "engineer" | "user";

describe("board groups and the rules that watch them (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const boards = [`sr-g1-${run}`, `sr-g2-${run}`, `sr-g3-${run}`];
  const users = {} as Record<Who, { id: string; token: string }>;
  const groupIds: string[] = [];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(path).set("Authorization", `Bearer ${users[who].token}`),
    delete: (path: string) => request(app.getHttpServer()).delete(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const hot = (deviceId: string) => ({
    deviceId,
    boot: 1,
    uptimeS: 60,
    gps: { hasFix: true, latE7: 209737850, lonE7: 1058420670, satellites: 9, inView: 14, antennaOpen: false },
    ir: { active: false, hits: 0 },
    motion: { accelMg: [0, 0, 1000], gyroDpsE1: [0, 0, 0], tempCE1: 600 },
  });

  before(async () => {
    void validateEnv();
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [["engineer", "ENGINEER"], ["user", "USER"]] as [Who, Role][]) {
      const email = `${who}-grp-${run}@test.local`;
      const phone = role === "USER" ? `03${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
    for (const deviceId of boards) {
      await db.device.create({ data: { deviceId, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.user.id } });
    }
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.rule.deleteMany({ where: { createdById: { in: ids } } });
    await db.deviceGroup.deleteMany({ where: { id: { in: groupIds } } });
    await db.sensorReading.deleteMany({ where: { deviceId: { in: boards } } });
    await db.deviceSnapshot.deleteMany({ where: { deviceId: { in: boards } } });
    await db.device.deleteMany({ where: { deviceId: { in: boards } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("makes a group from picked boards, filters the device list by it, and moves boards in and out", async () => {
    const made = await as("engineer").post("/api/device-groups").send({ name: `Kho ${run}`, deviceIds: [boards[0], boards[1], "sr-not-here"] });
    assert.equal(made.status, 200, made.text);
    groupIds.push(made.body.id);
    assert.equal(made.body.boards, 2, "a board not in the registry is passed over");
    const listed = await as("engineer").get(`/api/devices?group=${made.body.id}`);
    assert.deepEqual((listed.body.rows as { deviceId: string }[]).map((one) => one.deviceId).sort(), [boards[0], boards[1]]);
    const added = await as("engineer").post(`/api/device-groups/${made.body.id}/add`).send({ deviceIds: [boards[1], boards[2]] });
    assert.deepEqual([added.body.changed, added.body.group.boards], [1, 3], "a board already in is not added twice");
    const dropped = await as("engineer").post(`/api/device-groups/${made.body.id}/remove`).send({ deviceIds: [boards[2]] });
    assert.deepEqual([dropped.body.changed, dropped.body.group.boards], [1, 2]);
    const other = await as("engineer").post("/api/device-groups").send({ name: `Vườn ${run}` });
    groupIds.push(other.body.id);
    const clash = await as("engineer").patch(`/api/device-groups/${other.body.id}`).send({ name: `Kho ${run}` });
    assert.equal(clash.status, 409);
    assert.equal(clash.body.message, "GROUP_NAME_TAKEN");
    assert.equal((await as("user").get("/api/device-groups")).status, 403);
  });

  it("fires a GROUP rule for a board in the group only, and keeps the group while a rule watches it", async () => {
    const group = groupIds[0];
    const rule = await as("engineer")
      .post("/api/rules")
      .send({ name: `nóng ${run}`, scope: "GROUP", groupId: group, trigger: "TEMP_ABOVE", params: { celsius: 50 }, action: "NOTIFY", cooldownMin: 60 });
    assert.equal(rule.status, 200, rule.text);
    assert.equal(rule.body.group.id, group);
    await mqtt.ingest(`sr/${boards[2]}/up/sensors`, Buffer.from(JSON.stringify(hot(boards[2]))), false, new Date());
    assert.equal(await db.notification.count({ where: { ruleId: rule.body.id } }), 0, "a board outside the group");
    await mqtt.ingest(`sr/${boards[0]}/up/sensors`, Buffer.from(JSON.stringify(hot(boards[0]))), false, new Date());
    assert.equal(await db.notification.count({ where: { ruleId: rule.body.id } }), 1);
    const userGroup = await as("user").post("/api/rules").send({ name: "x", scope: "GROUP", groupId: group, trigger: "GPS_LOST", params: {}, action: "NOTIFY", cooldownMin: 5 });
    assert.equal(userGroup.status, 403);
    const busy = await as("engineer").delete(`/api/device-groups/${group}`);
    assert.equal(busy.status, 409);
    assert.equal(busy.body.message, "GROUP_IN_USE");
    await as("engineer").delete(`/api/rules/${rule.body.id}`);
    assert.equal((await as("engineer").delete(`/api/device-groups/${group}`)).status, 204);
    assert.equal(await db.device.count({ where: { deviceId: { in: boards } } }), 3, "the boards stay in the registry");
  });
});
