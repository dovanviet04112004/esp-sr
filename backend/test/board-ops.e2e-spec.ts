import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import type { DeviceCmdPayload } from "../src/common/generated/device_cmd.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
// Wide enough for a slow CI machine, narrow enough to tell the server's clock from a stale one.
const CLOCK_SLACK_MS = 5_000;

type Who = "engineer" | "owner" | "other";

describe("orders to one board on down/cmd and the server's clock (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const boards = { online: `sr-t7o-${run}`, offline: `sr-t7f-${run}`, others: `sr-t7x-${run}` };
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: DeviceCmdPayload }[] = [];

  const as = (who: Who) => ({
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const orders = (deviceId: string) => sent.filter((one) => one.topic === "cmd" && one.deviceId === deviceId).map((one) => one.payload);

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    mqtt.send = async (topic, deviceId, payload) => {
      sent.push({ topic, deviceId, payload: payload as DeviceCmdPayload });
    };
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { engineer: "ENGINEER", owner: "USER", other: "USER" };
    for (const [who, role] of Object.entries(roles) as [Who, Role][]) {
      const email = `${who}-t7o-${run}@test.local`;
      const phone = role === "USER" ? `09${String(Date.now() + Object.keys(users).length).slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    await db.device.createMany({
      data: [
        { deviceId: boards.online, status: "ACTIVE", online: true, ownerId: users.owner.id, board: "C" },
        { deviceId: boards.offline, status: "ACTIVE", online: false, ownerId: users.owner.id },
        { deviceId: boards.others, status: "ACTIVE", online: true, ownerId: users.other.id },
      ],
    });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.device.deleteMany({ where: { deviceId: { in: Object.values(boards) } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: Object.values(boards) } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("sends a capture to an online board for staff and for its owner, and logs each", async () => {
    const staff = await as("engineer").post(`/api/devices/${boards.online}/capture`).send({ mode: "JOURNAL" });
    assert.equal(staff.status, 202, staff.text);
    const owner = await as("owner").post(`/api/devices/${boards.online}/capture`).send({ mode: "PHOTO" });
    assert.equal(owner.status, 202, owner.text);
    assert.deepEqual(orders(boards.online), [
      { op: "CAPTURE", captureMode: "JOURNAL" },
      { op: "CAPTURE", captureMode: "PHOTO" },
    ]);
    assert.equal(await db.auditLog.count({ where: { action: "device.capture", subjectId: boards.online } }), 2);
    for (const mode of ["PREVIEW", "DETECT"]) {
      assert.equal((await as("owner").post(`/api/devices/${boards.online}/capture`).send({ mode })).status, 400, mode);
    }
  });

  it("refuses an offline board, and answers another owner's board as missing", async () => {
    const offline = await as("engineer").post(`/api/devices/${boards.offline}/capture`).send({ mode: "PHOTO" });
    assert.equal(offline.status, 409);
    assert.equal(offline.body.message, "DEVICE_OFFLINE");
    const foreign = await as("owner").post(`/api/devices/${boards.others}/capture`).send({ mode: "PHOTO" });
    assert.equal(foreign.status, 404);
    assert.deepEqual([...orders(boards.offline), ...orders(boards.others)], [], "nothing went down for either");
  });

  it("keeps SET_CONFIG and SET_TIME to staff and checks the key against device_cmd", async () => {
    const before = orders(boards.online).length;
    assert.equal((await as("owner").post(`/api/devices/${boards.online}/config`).send({ key: "afe/ns_engine", value: 1 })).status, 403);
    assert.equal((await as("owner").post(`/api/devices/${boards.online}/time`)).status, 403);
    const badKey = await as("engineer").post(`/api/devices/${boards.online}/config`).send({ key: "AFE/ns", value: 1 });
    assert.equal(badKey.status, 400);
    assert.deepEqual(badKey.body.fields, ["key"]);
    assert.equal(orders(boards.online).length, before, "refused orders send nothing");
    const config = await as("engineer").post(`/api/devices/${boards.online}/config`).send({ key: "afe/ns_engine", value: 1 });
    assert.equal(config.status, 202, config.text);
    const time = await as("engineer").post(`/api/devices/${boards.online}/time`);
    assert.equal(time.status, 202, time.text);
    const [setConfig, setTime] = orders(boards.online).slice(before);
    assert.deepEqual(setConfig, { op: "SET_CONFIG", key: "afe/ns_engine", value: 1 });
    assert.equal(setTime?.op, "SET_TIME");
    assert.ok(Math.abs((setTime?.utcMs ?? 0) - Date.now()) < CLOCK_SLACK_MS);
  });

  it("hands a board the server's clock as it comes online, and nothing as it leaves", async () => {
    const board = `sr-t7o-${run}`;
    const ask = (state: string) => mqtt.ingest(`sr/${board}/up/status`, Buffer.from(JSON.stringify({ deviceId: board, state })), false);
    const before = orders(board).length;
    await ask("OFFLINE");
    assert.equal(orders(board).length, before);
    await ask("ONLINE");
    const handed = orders(board).slice(before).filter((one) => one.op === "SET_TIME");
    assert.equal(handed.length, 1, "a board of a kind with a page gets its PIN too; the clock goes once");
    assert.ok(Math.abs((handed[0]?.utcMs ?? 0) - Date.now()) < CLOCK_SLACK_MS);
  });
});
