import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import type { DeviceCmdPayload } from "../src/common/generated/device_cmd.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
// Wide enough for a slow CI machine, narrow enough to tell the server's clock from a stale one.
const CLOCK_SLACK_MS = 5_000;
// How long the suite's capture orders wait for a board that never answers.
const ANSWER_S = 2;
const BOOT = 7;
const POLL_MS = 20;

type Who = "engineer" | "owner" | "other";

describe("orders to one board on down/cmd and the server's clock (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const boards = { online: `sr-t7o-${run}`, offline: `sr-t7f-${run}`, others: `sr-t7x-${run}`, bare: `sr-t7b-${run}` };
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: DeviceCmdPayload }[] = [];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const orders = (deviceId: string) => sent.filter((one) => one.topic === "cmd" && one.deviceId === deviceId).map((one) => one.payload);
  let eventSeq = 0;
  const up = (deviceId: string, topic: "event" | "record", payload: object) =>
    mqtt.ingest(`sr/${deviceId}/up/${topic}`, Buffer.from(JSON.stringify(payload)), false, new Date());
  // The board's side of one capture order: once the order reaches the broker, answer as svc_vision does, or stay silent.
  const capture = async (who: Who, deviceId: string, mode: string, answer: object | null) => {
    const before = orders(deviceId).length;
    let settled = false;
    const response = as(who)
      .post(`/api/devices/${deviceId}/capture`)
      .send({ mode })
      .then((res) => {
        settled = true;
        return res;
      });
    while (orders(deviceId).length === before && !settled) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    if (answer && orders(deviceId).length > before) {
      await up(deviceId, "event", { deviceId, seq: (eventSeq += 1), ...answer });
    }
    return response;
  };
  const shot = (captureSeq: number) => ({ kind: "CAPTURE", boot: BOOT, captureSeq, imageBytes: 120_000, saved: true });

  before(async () => {
    process.env.CAPTURE_ANSWER_SECONDS = String(ANSWER_S);
    void validateEnv();
    // Imported once the env above is set: the config reads it as the module loads.
    const { AppModule } = await import("../src/app.module.js");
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
        { deviceId: boards.offline, status: "ACTIVE", online: false, ownerId: users.owner.id, board: "C" },
        { deviceId: boards.others, status: "ACTIVE", online: true, ownerId: users.other.id },
        { deviceId: boards.bare, status: "ACTIVE", online: true, ownerId: users.owner.id, board: "B" },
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

  it("sends a capture to an online board for staff and for its owner, says what the board did, and logs each order sent", async () => {
    const journal = await capture("engineer", boards.online, "JOURNAL", shot(41));
    assert.deepEqual([journal.status, journal.body.state], [202, "TAKEN"], journal.text);
    const whileNoting = await capture("owner", boards.online, "PHOTO", shot(42));
    assert.deepEqual([whileNoting.status, whileNoting.body.message], [409, "VISION_BUSY"], "the note keeps the camera");
    assert.deepEqual(orders(boards.online), [{ op: "CAPTURE", captureMode: "JOURNAL" }], "a refused press sends nothing");
    await up(boards.online, "record", {
      capture: {
        deviceId: boards.online,
        boot: BOOT,
        captureSeq: 41,
        mode: "JOURNAL",
        uptimeMs: 9_000,
        sentBoot: BOOT,
        sentUptimeMs: 12_000,
        late: false,
        imageBytes: 120_000,
        sent: true,
        saved: true,
        noteMs: 2_000,
        noteBytes: 64_044,
        noteDropped: 0,
        noteSaved: true,
      },
    });

    const photo = await capture("owner", boards.online, "PHOTO", shot(43));
    assert.deepEqual([photo.status, photo.body.state], [202, "TAKEN"], "the note's record frees the camera");
    const busy = await capture("owner", boards.online, "PHOTO", { kind: "ERROR", code: "VISION_BUSY" });
    assert.deepEqual([busy.status, busy.body.message], [409, "VISION_BUSY"], "busy with a spoken order: the board said so");
    const broken = await capture("owner", boards.online, "PHOTO", { kind: "ERROR", code: "CAMERA_FAIL" });
    assert.deepEqual([broken.status, broken.body.message], [409, "CAMERA_FAIL"]);
    const silent = await capture("owner", boards.online, "PHOTO", null);
    assert.deepEqual([silent.status, silent.body.state], [202, "WAITING"], "no answer in CAPTURE_ANSWER_SECONDS");
    assert.equal(orders(boards.online).length, 5);
    assert.equal(await db.auditLog.count({ where: { action: "device.capture", subjectId: boards.online } }), 5, "each order sent is logged");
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

  it("lets the owner set the volume and the Wi-Fi from afar, keeps the password out of the audit, and shows what the board told", async () => {
    const before = orders(boards.online).length;
    assert.equal((await as("owner").post(`/api/devices/${boards.online}/volume`).send({ value: 60 })).status, 202);
    assert.equal((await as("owner").post(`/api/devices/${boards.online}/volume`).send({ value: 101 })).status, 400);
    assert.equal((await as("owner").post(`/api/devices/${boards.online}/wifi/scan`)).status, 202);
    const join = await as("owner").post(`/api/devices/${boards.online}/wifi/join`).send({ ssid: "Nhà Mới", password: "bi-mat-123" });
    assert.equal(join.status, 202, join.text);
    assert.equal((await as("owner").post(`/api/devices/${boards.online}/wifi/forget`).send({ ssid: "Nhà Cũ" })).status, 202);
    assert.deepEqual(orders(boards.online).slice(before), [
      { op: "SET_CONFIG", key: "speak/volume", value: 60 },
      { op: "WIFI_SCAN" },
      { op: "WIFI_JOIN", ssid: "Nhà Mới", password: "bi-mat-123" },
      { op: "WIFI_FORGET", ssid: "Nhà Cũ" },
    ]);
    const trail = await db.auditLog.findMany({ where: { subjectId: boards.online, action: { in: ["device.volume", "device.wifi"] } } });
    assert.equal(trail.length, 4);
    assert.ok(!JSON.stringify(trail.map((one) => one.meta)).includes("bi-mat-123"), "the Wi-Fi password never reaches the audit");
    assert.equal((await as("other").post(`/api/devices/${boards.online}/wifi/scan`)).status, 404, "another person's board answers as missing");
    assert.equal((await as("owner").post(`/api/devices/${boards.bare}/wifi/scan`)).body.message, "BOARD_NO_PAGE");
    assert.equal((await as("owner").post(`/api/devices/${boards.bare}/volume`).send({ value: 50 })).body.message, "FEATURE_MISSING");
    assert.equal((await as("owner").post(`/api/devices/${boards.bare}/capture`).send({ mode: "PHOTO" })).body.message, "FEATURE_MISSING");
    assert.equal((await as("owner").post(`/api/devices/${boards.offline}/volume`).send({ value: 50 })).body.message, "DEVICE_OFFLINE");

    const told = {
      deviceId: boards.online,
      joined: true,
      ssid: "Nhà Ba",
      ip: "192.168.1.23",
      rssiDbm: -48,
      known: [{ ssid: "Nhà Ba", secure: true }],
      networks: [{ ssid: "Quán", rssiDbm: -70, secure: false }],
      scanning: false,
      last: { op: "JOIN", ssid: "Nhà Mới", result: "NO_SERVER" },
    };
    await mqtt.ingest(`sr/${boards.online}/up/wifi`, Buffer.from(JSON.stringify(told)), true, new Date());
    await mqtt.ingest(
      `sr/${boards.online}/up/heartbeat`,
      Buffer.from(JSON.stringify({ deviceId: boards.online, fw: "0.1.2", uptimeS: 60, heapInternalFree: 40000, heapInternalMin: 20000,
        dmaOverflows: 0, framesDropped: 0, cleanDropped: 0, eventsDropped: 0, volumePercent: 60 })),
      false,
      new Date(),
    );
    const seen = await as("owner").get(`/api/devices/${boards.online}`);
    assert.equal(seen.status, 200, seen.text);
    assert.deepEqual(seen.body.wifi, told);
    assert.equal(seen.body.volumePercent, 60, "the owner sees the volume though the heartbeat is staff's");
    assert.equal(seen.body.heartbeat, null);
  });
});
