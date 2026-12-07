import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import { io, type Socket } from "socket.io-client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";
import { SOCKET_PATH } from "../src/modules/realtime/realtime.gateway.js";

const PASSWORD = "mot-mat-khau-thu-dai";
// Long enough for a socket.io frame to cross loopback, short enough that a quiet socket reads as quiet.
const QUIET_MS = 400;

type Who = "engineer" | "owner" | "stranger";

const sample = (levelDbfs: number, vad: boolean) => ({ doaDeg: 90, doaConf: 200, vad, levelDbfs, gainDb: 6 });

describe("device registry and the live feed (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  let base = "";
  const run = randomUUID().slice(0, 8);
  const board = `sr-t6-${run}`;
  const listed = [`sr-t6a-${run}`, `sr-t6b-${run}`];
  const users = {} as Record<Who, { id: string; email: string; token: string }>;
  const sockets: Socket[] = [];
  const ids = async (who: Who, query: string) =>
    ((await as(who).get(`/api/devices?${query}`)).body.rows as { deviceId: string }[]).map((one) => one.deviceId);

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const send = (topic: string, body: unknown, retained = false) =>
    mqtt.ingest(`sr/${board}/up/${topic}`, Buffer.from(JSON.stringify(body)), retained);
  const heartbeat = () => ({
    deviceId: board,
    fw: "1.4.2",
    models: "img-3fa2c1d0",
    uptimeS: 120,
    heapInternalFree: 61_000,
    heapInternalMin: 27_648,
    dmaOverflows: 0,
    framesDropped: 0,
    cleanDropped: 0,
    eventsDropped: 0,
  });

  type Heard = { feed: string; deviceId: string; body: Record<string, unknown> };
  function listen(who: Who): Promise<{ socket: Socket; heard: Heard[] }> {
    const socket = io(`${base}/feed`, { path: SOCKET_PATH, auth: { token: users[who].token }, transports: ["websocket"] });
    sockets.push(socket);
    const heard: Heard[] = [];
    socket.onAny((feed: string, news: { deviceId: string; body: Record<string, unknown> }) => heard.push({ feed, deviceId: news.deviceId, body: news.body }));
    return new Promise((resolve, reject) => {
      socket.on("connect", () => resolve({ socket, heard }));
      socket.on("connect_error", reject);
    });
  }

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.listen(0, "127.0.0.1");
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { engineer: "ENGINEER", owner: "USER", stranger: "USER" };
    for (const [who, role] of Object.entries(roles) as [Who, Role][]) {
      const email = `${who}-t6-${run}@test.local`;
      const user = await db.user.create({ data: { email, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, email, token: res.body.accessToken as string };
    }
  });

  after(async () => {
    for (const socket of sockets) {
      socket.close();
    }
    const ids = Object.values(users).map((one) => one.id);
    await db.device.deleteMany({ where: { deviceId: { in: [board, ...listed] } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: [board, ...listed] } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("takes a board it has never seen in as PENDING, shown to staff only", async () => {
    assert.equal(await send("status", { deviceId: board, state: "ONLINE", fw: "1.4.2" }), true);
    const row = await db.device.findUnique({ where: { deviceId: board } });
    assert.equal(row?.status, "PENDING");
    assert.equal(row?.online, true);
    assert.ok((await ids("engineer", `show=pending&search=${board}`)).includes(board));
    assert.ok(!(await ids("engineer", `show=online&search=${board}`)).includes(board));
    assert.deepEqual(await ids("owner", `show=pending&search=${board}`), []);
  });

  it("refuses a report off its schema and changes nothing", async () => {
    const { heapInternalMin: _dropped, ...broken } = heartbeat();
    assert.equal(await send("heartbeat", broken), true);
    const snapshot = await db.deviceSnapshot.findUnique({ where: { deviceId: board } });
    assert.equal(snapshot?.heartbeat ?? null, null);
  });

  it("keeps a PENDING board's latest reports but none of its events", async () => {
    await send("heartbeat", heartbeat());
    await send("event", { deviceId: board, seq: 1, kind: "WAKE", scorePermille: 900 });
    const device = await db.device.findUnique({ where: { deviceId: board }, include: { snapshot: true } });
    assert.equal(device?.fwVersion, "1.4.2");
    assert.equal(device?.modelsVersion, "img-3fa2c1d0");
    assert.equal((device?.snapshot?.heartbeat as { uptimeS?: number } | null)?.uptimeS, 120);
    assert.equal(await db.deviceEvent.count({ where: { deviceId: board } }), 0);
  });

  it("takes the chip, board, models and features a board reports, and keeps its health fields", async () => {
    await send("heartbeat", { ...heartbeat(), chip: "esp32s3", board: "C", chipTempC: 47, resetReason: "PANIC", i2sReadErrors: 2, coreLoadPct: [61, 34] });
    await send("status", {
      deviceId: board,
      state: "ONLINE",
      fw: "1.4.3",
      chip: "esp32s3",
      board: "C",
      models: "img-0badc0de",
      lastOtaResult: "OK",
      features: ["voice", "camera", "radio"],
    });
    const device = await db.device.findUnique({ where: { deviceId: board }, include: { snapshot: true } });
    assert.deepEqual([device?.chip, device?.board, device?.fwVersion, device?.modelsVersion], ["esp32s3", "C", "1.4.3", "img-0badc0de"]);
    assert.deepEqual(device?.features, ["voice", "camera"], "a key the api does not know is dropped");
    assert.equal((device?.snapshot?.heartbeat as { chipTempC?: number } | null)?.chipTempC, 47);
    assert.equal((device?.snapshot?.status as { lastOtaResult?: string } | null)?.lastOtaResult, "OK");
    assert.equal(await send("heartbeat", { ...heartbeat(), resetReason: "SOMETIMES" }), true, "a reason off the contract is dropped");
    const kept = await db.deviceSnapshot.findUnique({ where: { deviceId: board } });
    assert.equal((kept?.heartbeat as { resetReason?: string } | null)?.resetReason, "PANIC");
  });

  it("takes a batch of waiting boards in at once and gives them an owner", async () => {
    const res = await as("engineer")
      .post("/api/devices/accept")
      .send({ deviceIds: [board], ownerId: users.owner.id });
    assert.equal(res.status, 200, res.text);
    const taken = (res.body as { status: string; chip: string; board: string; features: string[] }[])[0];
    assert.deepEqual([taken?.status, taken?.chip, taken?.board, taken?.features], ["ACTIVE", "esp32s3", "C", ["voice", "camera"]]);
    assert.ok((await ids("owner", `search=${board}`)).includes(board));
    assert.ok(!(await ids("stranger", `search=${board}`)).includes(board));
    assert.equal((await as("stranger").get(`/api/devices/${board}`)).body.message, "DEVICE_NOT_FOUND");
  });

  it("keeps the parts and pins a board reports, shown to staff only", async () => {
    const hardware = {
      deviceId: board,
      chip: "esp32s3",
      board: "C",
      flashBytes: 16_777_216,
      psramBytes: 8_388_608,
      parts: [
        { kind: "mic", model: "INMP441", count: 1, up: true },
        { kind: "camera", model: "OV5640", count: 1, up: false },
      ],
      pins: [
        { name: "I2S_BCLK", gpio: 9, part: "mic" },
        { name: "CAM_XCLK", gpio: 18, part: "camera" },
      ],
    };
    await send("hardware", hardware, true);
    const staff = await as("engineer").get(`/api/devices/${board}`);
    assert.deepEqual(staff.body.hardware, hardware);
    assert.ok(staff.body.hardwareAt);
    assert.equal((await as("owner").get(`/api/devices/${board}`)).body.hardware, null);
    await send("hardware", { ...hardware, pins: [{ name: "I2S_BCLK", gpio: 99, part: "mic" }] });
    assert.deepEqual((await as("engineer").get(`/api/devices/${board}`)).body.hardware, hardware, "a report off its schema changes nothing");
  });

  it("keeps an ACTIVE board's events and folds its telemetry into one row a minute", async () => {
    await send("event", { deviceId: board, seq: 2, kind: "COMMAND", commandId: "bat_den", scorePermille: 910, marginPermille: 300 });
    await send("telemetry", { deviceId: board, seq: 1, state: "LISTEN", samples: [sample(-40, true), sample(-30, false)] });
    await send("telemetry", { deviceId: board, seq: 2, state: "LISTEN", samples: [sample(-20, true)] });
    const events = await db.deviceEvent.findMany({ where: { deviceId: board } });
    assert.deepEqual(events.map((one) => [one.kind, one.commandId]), [["COMMAND", "bat_den"]]);
    const rows = await db.telemetry.findMany({ where: { deviceId: board } });
    assert.ok(rows.length >= 1 && rows.length <= 2, "two batches land in one minute, or two across its edge");
    const total = rows.reduce((sum, one) => sum + one.samples, 0);
    assert.equal(total, 3);
    assert.equal(rows.reduce((sum, one) => sum + one.voicedSamples, 0), 2);
    assert.equal(Math.max(...rows.map((one) => one.levelDbfsPeak)), -20);
    const detail = await as("owner").get(`/api/devices/${board}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.events[0].kind, "COMMAND");
    const technical = ["chip", "fwVersion", "modelsVersion", "visionVersion", "heartbeat", "heartbeatAt", "telemetry", "update"];
    assert.deepEqual(technical.map((key) => detail.body[key] ?? null), technical.map(() => null), "a USER gets no technical part of a board");
    const staffView = await as("engineer").get(`/api/devices/${board}`);
    assert.equal(staffView.body.fwVersion, "1.4.3");
    assert.notEqual(staffView.body.telemetry, null);
    const listed = (await as("owner").get(`/api/devices?search=${board}`)).body.rows as Record<string, unknown>[];
    assert.deepEqual([listed[0]?.fwVersion, listed[0]?.heartbeat], [null, null]);
  });

  it("names a board and clears the name again", async () => {
    const named = await request(app.getHttpServer())
      .patch(`/api/devices/${board}`)
      .set("Authorization", `Bearer ${users.engineer.token}`)
      .send({ name: "Phòng khách" });
    assert.equal(named.body.name, "Phòng khách");
    const cleared = await request(app.getHttpServer())
      .patch(`/api/devices/${board}`)
      .set("Authorization", `Bearer ${users.engineer.token}`)
      .send({ name: null });
    assert.equal(cleared.status, 200, cleared.text);
    assert.equal(cleared.body.name, null);
  });

  it("refuses a chip or a board kind typed in, since only the board reports them", async () => {
    const taken = await as("engineer").post("/api/devices/accept").send({ deviceIds: [listed[1]], chip: "esp32s3" });
    assert.equal(taken.status, 400);
    assert.equal(taken.body.message, "VALIDATION_FAILED");
    assert.deepEqual(taken.body.fields, ["chip"]);
    const edited = await request(app.getHttpServer())
      .patch(`/api/devices/${listed[1]}`)
      .set("Authorization", `Bearer ${users.engineer.token}`)
      .send({ board: "C" });
    assert.equal(edited.status, 400);
    assert.deepEqual(edited.body.fields, ["board"]);
  });

  it("marks the board OFFLINE when its last will arrives", async () => {
    await send("status", { deviceId: board, state: "OFFLINE" }, true);
    const row = await db.device.findUnique({ where: { deviceId: board } });
    assert.equal(row?.online, false);
  });

  it("takes a board into the registry only once it connects, never typed in by hand", async () => {
    const typed = await as("engineer").post("/api/devices").send({ items: [{ deviceId: listed[0] }] });
    assert.equal(typed.status, 404);
    assert.equal(await db.device.count({ where: { deviceId: listed[0] } }), 0);
    await mqtt.ingest(`sr/${listed[0]}/up/status`, Buffer.from(JSON.stringify({ deviceId: listed[0], state: "ONLINE" })), false);
    const res = await as("engineer").post("/api/devices/accept").send({ deviceIds: [listed[0]], ownerId: users.owner.id });
    assert.equal(res.status, 200, res.text);
    const row = await db.device.findUnique({ where: { deviceId: listed[0] } });
    assert.equal(row?.status, "ACTIVE");
    assert.equal(row?.ownerId, users.owner.id);
  });

  it("finds a board by its name without marks, pages the list and counts it", async () => {
    assert.deepEqual(await ids("engineer", `search=${encodeURIComponent(`phong khach ${run}`)}`), []);
    await request(app.getHttpServer())
      .patch(`/api/devices/${listed[0]}`)
      .set("Authorization", `Bearer ${users.engineer.token}`)
      .send({ name: `Phòng khách ${run}` });
    assert.deepEqual(await ids("engineer", `search=${encodeURIComponent(`phong khach ${run}`)}`), [listed[0]]);
    assert.deepEqual(await ids("engineer", `search=${encodeURIComponent(`%${run}`)}`), [], "a typed % matches only itself");
    const first = await as("engineer").get(`/api/devices?search=${run}&take=1`);
    assert.equal(first.body.rows.length, 1);
    assert.equal(first.body.total, 2);
    assert.equal(first.body.totalIsExact, true);
    const second = await as("engineer").get(`/api/devices?search=${run}&take=1&skip=1`);
    assert.notEqual(second.body.rows[0].deviceId, first.body.rows[0].deviceId);
    const counts = (await as("owner").get("/api/devices/counts")).body as { all: number; pending: number };
    assert.equal(counts.pending, 0);
    assert.equal(counts.all, (await as("owner").get("/api/devices")).body.total);
  });

  it("reads the features of a board whose firmware predates the list from its kind, and adds them up for each viewer", async () => {
    const legacy = await as("engineer").get(`/api/devices/${listed[0]}`);
    assert.deepEqual(legacy.body.features, [], "a board that reported neither features nor a kind has none");
    await mqtt.ingest(`sr/${listed[0]}/up/status`, Buffer.from(JSON.stringify({ deviceId: listed[0], state: "ONLINE", board: "B" })), false);
    const older = await as("engineer").get(`/api/devices/${listed[0]}`);
    assert.deepEqual(older.body.features, ["voice", "ota"]);
    const counts = await as("owner").get("/api/devices/counts");
    assert.deepEqual(counts.body.features, ["voice", "camera", "ota"], "the owner's two boards between them");
    assert.deepEqual((await as("stranger").get("/api/devices/counts")).body.features, [], "a viewer without boards has none");
    const recording = await ids("engineer", `search=${run}&recording=true`);
    assert.deepEqual(recording, [], "neither board reports samples");
  });

  it("gives many boards one owner at once, staff only and only boards that exist", async () => {
    const res = await as("engineer")
      .post("/api/devices/update-many")
      .send({ deviceIds: [listed[0], `sr-none-${run}`], ownerId: null });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.updated, [listed[0]]);
    assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId: listed[0] } })).ownerId, null);
    assert.equal((await as("owner").post("/api/devices/update-many").send({ deviceIds: [board], ownerId: null })).status, 403);
    const typed = await as("engineer").post("/api/devices/update-many").send({ deviceIds: [board], chip: "esp32s3" });
    assert.equal(typed.status, 400, "a chip is the board's to report");
    const empty = await as("engineer").post("/api/devices/update-many").send({ deviceIds: [board] });
    assert.equal(empty.body.message, "NOTHING_TO_CHANGE");
  });

  it("tells staff and the board's owner as reports arrive, and nobody else", async () => {
    const staff = await listen("engineer");
    const owner = await listen("owner");
    const stranger = await listen("stranger");
    await send("status", { deviceId: board, state: "ONLINE", fw: "1.4.2" });
    await send("heartbeat", heartbeat());
    await new Promise((done) => setTimeout(done, QUIET_MS));
    for (const { heard } of [staff, owner]) {
      assert.ok(heard.some((one) => one.feed === "device" && one.deviceId === board));
    }
    assert.ok(!stranger.heard.some((one) => one.deviceId === board));
    const told = (heard: Heard[]) => heard.filter((one) => one.feed === "device" && one.deviceId === board).at(-1)?.body;
    assert.equal(told(staff.heard)?.fwVersion, "1.4.2");
    assert.equal(told(owner.heard)?.fwVersion, null, "the owner's news carries no version, health or update");
    await send("telemetry", { deviceId: board, seq: 9, state: "LISTEN", samples: [sample(-30, true)] });
    await new Promise((done) => setTimeout(done, QUIET_MS));
    assert.ok(staff.heard.some((one) => one.feed === "telemetry" && one.deviceId === board));
    assert.ok(!owner.heard.some((one) => one.feed === "telemetry"), "telemetry is for staff");
  });

  it("refuses a socket without a live ticket", async () => {
    const socket = io(`${base}/feed`, { path: SOCKET_PATH, auth: { token: "x.y.z" }, transports: ["websocket"], reconnection: false });
    sockets.push(socket);
    const cut = await new Promise<boolean>((done) => {
      socket.on("disconnect", () => done(true));
      setTimeout(() => done(false), QUIET_MS * 3);
    });
    assert.ok(cut);
  });
});
