import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import type { NoticeKind, Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { LoginLockout } from "../src/modules/auth/login-lockout.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";
import { itemKey } from "../src/modules/notifications/notice-items.service.js";
import { NoticeSweep } from "../src/modules/notifications/notice-sweep.service.js";
import { RolloutsService } from "../src/modules/releases/rollouts.service.js";
import { SAMPLE_JUDGED } from "../src/modules/samples/samples.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const BOARD_API_URL = "http://192.0.2.10:8080/api";
const MS_PER_MIN = 60_000;
const MS_PER_HOUR = 3_600_000;
const KIB = 1024;

type Who = "admin" | "engineer" | "owner" | "other";

describe("built-in notification kinds, their audiences and the inbox (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  let sweep: NoticeSweep;
  const run = randomUUID().slice(0, 8);
  const mine = `sr-tn-m-${run}`;
  const theirs = `sr-tn-t-${run}`;
  const bench = `sr-tn-b-${run}`;
  const extra: string[] = [];
  const users = {} as Record<Who, { id: string; token: string }>;
  const jobIds: string[] = [];
  const chainIds: string[] = [];
  const releaseIds: string[] = [];
  const speakerIds: string[] = [];
  const phraseIds: string[] = [];
  const workers: string[] = [];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(`/api${path}`).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(`/api${path}`).set("Authorization", `Bearer ${users[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(`/api${path}`).set("Authorization", `Bearer ${users[who].token}`),
  });
  const up = (deviceId: string, topic: string, body: Record<string, unknown>, at = new Date()) =>
    mqtt.ingest(`sr/${deviceId}/up/${topic}`, Buffer.from(JSON.stringify({ deviceId, ...body })), false, at);
  const heartbeat = (deviceId: string, extra: Record<string, unknown> = {}, at = new Date()) =>
    up(deviceId, "heartbeat", {
      fw: "0.1.6",
      uptimeS: 600,
      heapInternalFree: 40 * KIB,
      heapInternalMin: 20 * KIB,
      dmaOverflows: 0,
      framesDropped: 0,
      cleanDropped: 0,
      eventsDropped: 0,
      ...extra,
    }, at);
  const sensors = (deviceId: string, gps: Record<string, unknown>, at: Date) =>
    up(deviceId, "sensors", {
      boot: 1,
      uptimeS: 60,
      gps: { hasFix: false, latE7: 0, lonE7: 0, satellites: 0, inView: 3, antennaOpen: false, ...gps },
      ir: { active: false, hits: 0 },
    }, at);
  const rowsOf = (who: Who, kind: NoticeKind) => db.notification.findMany({ where: { userId: users[who].id, kind }, orderBy: { createdAt: "asc" } });
  const itemOf = (key: string) => db.noticeItem.findUnique({ where: { key } });
  const holders = async (key: string) => {
    const item = await itemOf(key);
    const rows = item ? await db.notification.findMany({ where: { itemId: item.id, leftAt: null }, select: { userId: true } }) : [];
    const ours = new Map(Object.entries(users).map(([who, one]) => [one.id, who]));
    return rows.flatMap((row) => (ours.has(row.userId) ? [ours.get(row.userId) as Who] : [])).sort();
  };

  before(async () => {
    process.env.QUEUE_PREFIX = `tn${run}`;
    process.env.BOARD_API_URL = BOARD_API_URL;
    void validateEnv();
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    sweep = app.get(NoticeSweep);
    // No broker in the suites: what would go down to a board is dropped here.
    mqtt.send = async () => undefined;
    const hash = await hashPassword(PASSWORD);
    const roles: [Who, Role][] = [["admin", "ADMIN"], ["engineer", "ENGINEER"], ["owner", "USER"], ["other", "USER"]];
    for (const [who, role] of roles) {
      const email = `${who}-tn-${run}@test.local`;
      const phone = role === "USER" ? `07${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      assert.equal(login.status, 200, login.text);
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
    await db.device.createMany({
      data: [
        { deviceId: mine, name: `Bếp ${run}`, status: "ACTIVE", online: true, chip: "esp32s3", board: `n${run}`, ownerId: users.owner.id, fwVersion: "0.1.0" },
        { deviceId: theirs, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.other.id },
        { deviceId: bench, status: "ACTIVE", online: true, chip: "esp32s3", board: "B" },
      ],
    });
  });

  after(async () => {
    const people = Object.values(users).map((one) => one.id);
    const boards = [mine, theirs, bench, ...extra];
    await db.boardTake.deleteMany({ where: { deviceId: { in: boards } } });
    await db.sample.deleteMany({ where: { speakerId: { in: speakerIds } } });
    await db.recordingSession.deleteMany({ where: { speakerId: { in: speakerIds } } });
    await db.boardWork.deleteMany({ where: { deviceId: { in: boards } } });
    await db.speaker.deleteMany({ where: { id: { in: speakerIds } } });
    await db.phrase.deleteMany({ where: { id: { in: phraseIds } } });
    await db.job.deleteMany({ where: { id: { in: jobIds } } });
    await db.chain.deleteMany({ where: { id: { in: chainIds } } });
    await db.worker.deleteMany({ where: { name: { in: workers } } });
    await db.noticeItem.deleteMany({ where: { OR: [{ deviceId: { in: boards } }, { key: { contains: run } }] } });
    await db.notification.deleteMany({ where: { OR: [{ userId: { in: people } }, { subjectId: { in: [...jobIds, ...chainIds] } }] } });
    await db.captureArrival.deleteMany({ where: { deviceId: { in: boards } } });
    await db.sensorReading.deleteMany({ where: { deviceId: { in: boards } } });
    await db.deviceSnapshot.deleteMany({ where: { deviceId: { in: boards } } });
    await db.deviceOwnership.deleteMany({ where: { deviceId: { in: boards } } });
    await db.device.deleteMany({ where: { deviceId: { in: boards } } });
    await db.release.deleteMany({ where: { id: { in: releaseIds } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: people } }, { subjectId: { in: [...boards, ...people] } }] } });
    await db.user.deleteMany({ where: { id: { in: people } } });
    await app.close();
  });

  it("BOARD_OFFLINE: tells the owner and staff once while a board stays offline, clears it when it is back", async () => {
    const now = new Date();
    await db.device.update({ where: { deviceId: mine }, data: { online: false, lastSeenAt: new Date(now.getTime() - 2 * MS_PER_HOUR) } });
    await sweep.sweep(now);
    await sweep.sweep(new Date(now.getTime() + MS_PER_MIN));
    const key = itemKey("BOARD_OFFLINE", mine);
    assert.equal((await itemOf(key))?.state, "OPEN");
    assert.deepEqual(await holders(key), ["admin", "engineer", "owner"], "the board's owner and staff, never another USER");
    assert.equal((await rowsOf("owner", "BOARD_OFFLINE")).length, 1, "two sweeps, one row");
    assert.equal((await as("owner").get("/notifications/counts")).body.action, 1);
    assert.equal((await as("other").get("/notifications?status=action")).body.total, 0);

    await up(mine, "status", { state: "ONLINE", fw: "0.1.0" });
    const closed = await itemOf(key);
    assert.equal(closed, null, "the cleared work moves aside, keeping its key for the next spell");
    const moved = await db.noticeItem.findFirst({ where: { kind: "BOARD_OFFLINE", deviceId: mine } });
    assert.equal(moved?.state, "CLEARED");
    const [row] = await rowsOf("owner", "BOARD_OFFLINE");
    assert.notEqual(row.readAt, null, "closed work reads as read for every holder");
    assert.equal((await as("owner").get("/notifications/counts")).body.action, 0);
  });

  it("a hand close holds the key while the condition lasts, and the next spell opens fresh work", async () => {
    const now = new Date();
    await db.device.update({ where: { deviceId: mine }, data: { online: false, lastSeenAt: new Date(now.getTime() - 2 * MS_PER_HOUR) } });
    await sweep.sweep(now);
    const key = itemKey("BOARD_OFFLINE", mine);
    const open = await itemOf(key);
    const [row] = await db.notification.findMany({ where: { itemId: open?.id, userId: users.engineer.id } });
    const done = await as("engineer").post("/notifications/resolve").send({ ids: [row.id] });
    assert.deepEqual(done.body, { done: 1, skipped: [] });
    const resolved = await itemOf(key);
    assert.deepEqual([resolved?.state, resolved?.outcome, resolved?.actorId], ["DONE", "RESOLVED", users.engineer.id]);
    await sweep.sweep(new Date(now.getTime() + MS_PER_MIN));
    assert.equal((await itemOf(key))?.state, "DONE", "still offline, not opened again");
    await up(mine, "status", { state: "ONLINE", fw: "0.1.0" });
    await db.device.update({ where: { deviceId: mine }, data: { online: false, lastSeenAt: new Date(now.getTime() - 2 * MS_PER_HOUR) } });
    await sweep.sweep(new Date(now.getTime() + 2 * MS_PER_MIN));
    assert.equal((await itemOf(key))?.state, "OPEN", "back online then offline again is a new spell");
    await up(mine, "status", { state: "ONLINE", fw: "0.1.0" });
  });

  it("BOARD_CARD: no card opens work for the owner and staff, a fine card clears it; a board without a slot says nothing", async () => {
    const key = itemKey("BOARD_CARD", mine);
    await heartbeat(mine, { sd: { mounted: false } });
    const open = await itemOf(key);
    assert.equal(open?.state, "OPEN");
    assert.equal((open?.facts as { problem: string }).problem, "NO_CARD");
    assert.deepEqual(await holders(key), ["admin", "engineer", "owner"]);
    await heartbeat(mine, { sd: { mounted: true, totalMib: 1000, freeMib: 50, pending: 0, pruned: 0, writeFailures: 0 } });
    assert.equal((await itemOf(key))?.state, "OPEN", "a nearly full card is still trouble");
    assert.equal(((await itemOf(key))?.facts as { problem: string }).problem, "CARD_FULL");
    await heartbeat(mine, { sd: { mounted: true, totalMib: 1000, freeMib: 900, pending: 0, pruned: 0, writeFailures: 0 } });
    assert.equal(await itemOf(key), null);
    await heartbeat(theirs);
    assert.equal(await itemOf(itemKey("BOARD_CARD", theirs)), null);
  });

  it("BOARD_RAM_LOW: RAM under NOTICE_RAM_MIN_KIB goes to staff only, a heartbeat above clears it", async () => {
    const key = itemKey("BOARD_RAM_LOW", mine);
    await heartbeat(mine, { heapInternalMin: 2 * KIB });
    assert.equal((await itemOf(key))?.state, "OPEN");
    assert.deepEqual(await holders(key), ["admin", "engineer"], "RAM is the engineers' business, never the owner's");
    await heartbeat(mine, { heapInternalMin: 30 * KIB });
    assert.equal(await itemOf(key), null);
  });

  it("BOARD_RESET: a crash is told to staff once per boot; a plain restart is not", async () => {
    const at = new Date();
    await heartbeat(mine, { resetReason: "PANIC", uptimeS: 100 }, at);
    await heartbeat(mine, { resetReason: "PANIC", uptimeS: 130 }, new Date(at.getTime() + 30_000));
    assert.equal((await rowsOf("engineer", "BOARD_RESET")).filter((row) => row.deviceId === mine).length, 1);
    assert.equal((await rowsOf("owner", "BOARD_RESET")).length, 0);
    await heartbeat(theirs, { resetReason: "SW", uptimeS: 50 });
    assert.equal((await rowsOf("engineer", "BOARD_RESET")).filter((row) => row.deviceId === theirs).length, 0);
  });

  it("BOARD_GPS: an open antenna, then no position for the threshold while reporting; a position clears it", async () => {
    const key = itemKey("BOARD_GPS", theirs);
    const now = new Date();
    await sensors(theirs, { antennaOpen: true }, now);
    await sweep.sweep(now);
    assert.equal(((await itemOf(key))?.facts as { problem: string }).problem, "ANTENNA_OPEN");
    assert.deepEqual(await holders(key), ["admin", "engineer", "other"], "the owner of that board, never the other USER");
    await sensors(theirs, { hasFix: true, latE7: 210000000, lonE7: 1058000000, satellites: 8 }, new Date(now.getTime() + 1000));
    await sweep.sweep(new Date(now.getTime() + 2000));
    assert.equal(await itemOf(key), null);

    await sensors(bench, {}, new Date(now.getTime() - 40 * MS_PER_MIN));
    await sensors(bench, {}, now);
    await sweep.sweep(now);
    const lost = await itemOf(itemKey("BOARD_GPS", bench));
    assert.equal((lost?.facts as { problem: string }).problem, "NO_FIX");
    assert.deepEqual(await holders(itemKey("BOARD_GPS", bench)), ["admin", "engineer"], "a board without an owner reaches staff alone");
  });

  it("BOARD_UPDATE and UPDATE_FAILED: the owner hears the update without versions, staff get work when it fails", async () => {
    const release = await db.release.create({
      data: {
        kind: "FIRMWARE",
        chip: "esp32s3",
        board: `n${run}`,
        version: "0.2.0",
        objectKey: `releases/tn-${run}.bin`,
        sha256: randomBytes(32).toString("hex"),
        sizeBytes: 1000,
        contents: {},
        machine: "tn",
        commit: "0".repeat(40),
      },
    });
    releaseIds.push(release.id);
    const rollouts = app.get(RolloutsService);
    const staff = { userId: users.engineer.id, role: "ENGINEER" as const, sessionId: "tn" };
    assert.deepEqual((await rollouts.offer(release.id, [mine], staff)).offered, [mine]);
    let [told] = await rowsOf("owner", "BOARD_UPDATE");
    assert.equal((told.facts as { stage: string }).stage, "OFFERED");
    assert.equal(JSON.stringify(told.facts).includes("0.2.0"), false, "no version reaches an end user");

    await up(mine, "status", { state: "ONLINE", fw: "0.1.0", lastOtaResult: "FETCH_FAILED" }, new Date(Date.now() + 1000));
    [told] = await rowsOf("owner", "BOARD_UPDATE");
    assert.deepEqual([(told.facts as { stage: string }).stage, told.readAt, told.remindCount], ["FAILED", null, 1]);
    const key = itemKey("UPDATE_FAILED", mine);
    assert.equal((await itemOf(key))?.state, "OPEN");
    assert.deepEqual(await holders(key), ["admin", "engineer"]);

    assert.deepEqual((await rollouts.offer(release.id, [mine], staff)).offered, [mine]);
    assert.equal(await itemOf(key), null, "a new offer replaces the failed one");
    await up(mine, "status", { state: "ONLINE", fw: "0.2.0", lastOtaResult: "OK" }, new Date(Date.now() + 2000));
    [told] = await rowsOf("owner", "BOARD_UPDATE");
    assert.equal((told.facts as { stage: string }).stage, "DONE");
    assert.equal((await rowsOf("other", "BOARD_UPDATE")).length, 0);
  });

  it("BOARD_PENDING: a board waiting reaches staff, and taking it in closes the work with who took it", async () => {
    const waiting = `sr-tn-p-${run}`;
    extra.push(waiting);
    await db.device.create({ data: { deviceId: waiting, status: "PENDING", online: true } });
    await sweep.sweep();
    const key = itemKey("BOARD_PENDING", waiting);
    assert.deepEqual(await holders(key), ["admin", "engineer"]);
    const took = await as("engineer").post("/devices/accept").send({ deviceIds: [waiting] });
    assert.equal(took.status, 200, took.text);
    const closed = await itemOf(key);
    assert.deepEqual([closed?.state, closed?.outcome, closed?.actorId], ["DONE", "ACCEPTED", users.engineer.id]);
    const row = (await as("admin").get("/notifications?status=all&category=BOARDS")).body.rows.find((one: { item: { key: string } | null }) => one.item?.key === key);
    assert.equal(row.item.actor.id, users.engineer.id, "every holder reads who took it in");
  });

  it("BOARD_CLAIMED: staff hear that a user took a board through a link; the user who took it does not", async () => {
    const loose = `sr-tn-c-${run}`;
    extra.push(loose);
    await db.device.create({ data: { deviceId: loose, status: "ACTIVE", online: true, chip: "esp32s3", board: "C" } });
    const link = await as("engineer").post("/claims/link").send({ deviceId: loose });
    assert.equal(link.status, 201, link.text);
    const code = new URL(link.body.url as string).searchParams.get("code");
    const taken = await as("other").post("/claims/take").send({ code });
    assert.equal(taken.status, 200, taken.text);
    assert.equal((await rowsOf("admin", "BOARD_CLAIMED")).filter((row) => row.deviceId === loose).length, 1);
    assert.equal((await rowsOf("other", "BOARD_CLAIMED")).length, 0);
  });

  it("CAPTURE_STUCK: a record waiting for its files past the threshold reaches staff, and clears once none waits", async () => {
    await db.captureArrival.create({
      data: { deviceId: mine, boot: 1, captureSeq: 7, kind: "RECORD", record: {}, uptimeMs: 1, receivedAt: new Date(Date.now() - 7 * MS_PER_HOUR) },
    });
    const capture = (captureSeq: number, hoursAgo: number, imageKey: string | null) => {
      const at = new Date(Date.now() - hoursAgo * MS_PER_HOUR);
      return {
        deviceId: mine, boot: 1, captureSeq, uptimeMs: 1, mode: "PHOTO" as const, clock: "BOARD" as const, takenAt: at, listedAt: at, receivedAt: at,
        late: false, imageBytes: 10, imageKey, noteBytes: 0, noteMs: 0, noteDropped: 0,
      };
    };
    // Short of its picture for long, whole, and short of it only just now: the first alone joins the sample's record.
    await db.capture.createMany({ data: [capture(8, 7, null), capture(9, 7, "x.jpg"), capture(10, 1, null)] });
    // What a deleted capture leaves waits for nothing.
    await db.captureArrival.create({ data: { deviceId: mine, boot: 1, captureSeq: 11, kind: "RECORD", uptimeMs: 1, receivedAt: new Date(Date.now() - 7 * MS_PER_HOUR) } });
    await sweep.sweep();
    const key = itemKey("CAPTURE_STUCK", mine);
    assert.equal(((await itemOf(key))?.facts as { count: number }).count, 2);
    assert.deepEqual(await holders(key), ["admin", "engineer"]);
    await db.captureArrival.deleteMany({ where: { deviceId: mine } });
    await db.capture.deleteMany({ where: { deviceId: mine } });
    await sweep.sweep();
    assert.equal(await itemOf(key), null);
  });

  it("SAMPLE_REQUEST and SAMPLE_AGAIN: the owner gets the work, hears of slots turned down, and the work closes when full", async () => {
    const phrase = await db.phrase.create({ data: { text: `vừng ơi ${run}`, kind: "WAKE", active: false } });
    phraseIds.push(phrase.id);
    const speaker = await db.speaker.create({ data: { code: `tn_${run}`, name: `Người ${run}` } });
    speakerIds.push(speaker.id);
    const work = await db.boardWork.create({ data: { deviceId: mine, phraseIds: [phrase.id], styles: ["NORMAL"], takes: 2 } });
    const session = await db.recordingSession.create({
      data: { speakerId: speaker.id, source: "BOARD", deviceId: mine, workId: work.id, phraseIds: [phrase.id], styles: ["NORMAL"], takes: 2 },
    });
    await sweep.sweep();
    const key = itemKey("SAMPLE_REQUEST", work.id);
    assert.deepEqual(await holders(key), ["owner"], "the board's owner alone");
    assert.equal(((await itemOf(key))?.facts as { perPerson: number }).perPerson, 2);

    const judge = async (take: number, status: "REJECTED" | "ACCEPTED") => {
      const sample = await db.sample.create({
        data: {
          source: "BOARD",
          sessionId: session.id,
          deviceId: mine,
          speakerId: speaker.id,
          phraseId: phrase.id,
          style: "NORMAL",
          take,
          objectKey: `${speaker.code}/${session.id}/${randomUUID()}.wav`,
          sha256: randomBytes(32).toString("hex"),
          sizeBytes: 1,
          durationMs: 1000,
          rateHz: 16000,
          channels: 1,
          status,
        },
      });
      await db.boardTake.create({ data: { sessionId: session.id, deviceId: mine, phraseId: phrase.id, style: "NORMAL", take, seconds: 8, state: "RECORDED", sampleId: sample.id } });
      await app.get(EventEmitter2).emitAsync(SAMPLE_JUDGED, sample.id);
    };
    await judge(1, "REJECTED");
    let [again] = await rowsOf("owner", "SAMPLE_AGAIN");
    assert.equal((again.facts as { count: number }).count, 1);
    await db.notification.update({ where: { id: again.id }, data: { readAt: new Date() } });
    await judge(2, "REJECTED");
    [again] = await rowsOf("owner", "SAMPLE_AGAIN");
    assert.deepEqual([(again.facts as { count: number }).count, again.readAt, again.remindCount], [2, null, 1], "one row, back as unread with the new count");
    assert.equal((await rowsOf("other", "SAMPLE_AGAIN")).length, 0);

    await db.boardTake.deleteMany({ where: { sessionId: session.id } });
    await judge(1, "ACCEPTED");
    assert.equal((await itemOf(key))?.state, "OPEN", "one slot of two");
    await judge(2, "ACCEPTED");
    const done = await itemOf(key);
    assert.deepEqual([done?.state, done?.outcome], ["DONE", "COMPLETED"]);

    const next = await db.boardWork.create({ data: { deviceId: mine, phraseIds: [phrase.id], styles: ["NORMAL"], takes: 1 } });
    await sweep.sweep();
    await db.boardWork.update({ where: { id: next.id }, data: { closedAt: new Date() } });
    await sweep.sweep();
    assert.equal((await itemOf(itemKey("SAMPLE_REQUEST", next.id)))?.state, "EXPIRED", "work closed unfinished expires");
  });

  it("SAMPLES_WAITING: a sample waiting past the threshold reaches staff once; none waiting that long closes it", async () => {
    const phrase = await db.phrase.create({ data: { text: `bật quạt ${run}`, kind: "COMMAND", commandId: `quat_${run}`, active: false } });
    phraseIds.push(phrase.id);
    const speaker = await db.speaker.create({ data: { code: `tnw_${run}`, name: `Người chờ ${run}` } });
    speakerIds.push(speaker.id);
    const sample = await db.sample.create({
      data: {
        source: "IMPORT",
        speakerId: speaker.id,
        phraseId: phrase.id,
        objectKey: `${speaker.code}/old.wav`,
        sha256: randomBytes(32).toString("hex"),
        sizeBytes: 1,
        durationMs: 1000,
        rateHz: 16000,
        channels: 1,
        status: "REVIEW",
        createdAt: new Date(Date.now() - 30 * MS_PER_HOUR),
      },
    });
    await sweep.sweep();
    await sweep.sweep();
    const key = itemKey("SAMPLES_WAITING", "review");
    assert.equal((await itemOf(key))?.state, "OPEN");
    assert.deepEqual(await holders(key), ["admin", "engineer"]);
    assert.equal((await rowsOf("engineer", "SAMPLES_WAITING")).filter((row) => row.itemId !== null).length, 1);
    await db.sample.delete({ where: { id: sample.id } });
    const others = await db.sample.count({ where: { status: "REVIEW", createdAt: { lt: new Date(Date.now() - 24 * MS_PER_HOUR) } } });
    await sweep.sweep();
    if (others === 0) {
      assert.equal(await itemOf(key), null, "the work closed and moved aside");
      const closed = await db.noticeItem.findFirst({ where: { kind: "SAMPLES_WAITING", key: { startsWith: `${key}:` } }, orderBy: { closedAt: "desc" } });
      assert.deepEqual([closed?.state, closed?.outcome], ["DONE", "COMPLETED"]);
    }
  });

  it("JOB_DONE and JOB_FAILED: a run done goes to who started it, a run failed to all staff, never to a USER", async () => {
    const now = new Date();
    const job = await db.job.create({
      data: { goal: `tn-goal-${run}`, group: "build", status: "DONE", finishedAt: now, createdById: users.engineer.id },
    });
    jobIds.push(job.id);
    const chain = await db.chain.create({ data: { chain: `wake-${run}`, group: "wake", status: "FAILED", finishedAt: now, createdById: users.admin.id } });
    chainIds.push(chain.id);
    await sweep.sweep();
    await sweep.sweep();
    assert.equal((await rowsOf("engineer", "JOB_DONE")).filter((row) => row.subjectId === job.id).length, 1);
    assert.equal((await rowsOf("admin", "JOB_DONE")).filter((row) => row.subjectId === job.id).length, 0, "done is the starter's news");
    for (const who of ["admin", "engineer"] as const) {
      assert.equal((await rowsOf(who, "JOB_FAILED")).filter((row) => row.subjectId === chain.id).length, 1);
    }
    assert.equal((await rowsOf("owner", "JOB_FAILED")).length, 0);
    const shown = (await as("engineer").get("/notifications?category=TRAINING")).body.rows as { subject: { name: string; id: string } }[];
    assert.ok(shown.some((one) => one.subject.id === chain.id && one.subject.name === `wake-${run}`));
  });

  it("SYSTEM_ALERT: a job machine gone silent reaches ADMIN alone, and clears when it reports again", async () => {
    const name = `tn-${run}`;
    workers.push(name);
    await db.worker.create({ data: { name, gpu: false, commit: "0".repeat(40), goals: [], beatAt: new Date(Date.now() - MS_PER_HOUR) } });
    assert.equal((await as("engineer").post("/system/health/watch")).status, 403);
    assert.equal((await as("admin").post("/system/health/watch")).status, 200);
    const key = itemKey("SYSTEM_ALERT", `worker-${name}`);
    assert.equal((await itemOf(key))?.level, "CRITICAL");
    assert.deepEqual(await holders(key), ["admin"]);
    assert.ok((await as("admin").get("/notifications/counts")).body.critical >= 1, "the ADMIN's bell turns red");
    await db.worker.update({ where: { name }, data: { beatAt: new Date() } });
    await as("admin").post("/system/health/watch");
    assert.equal(await itemOf(key), null);
  });

  it("ACCOUNT_LOCKED: a sign-in name locked everywhere after too many misses reaches ADMIN, naming the account", async () => {
    const lockout = app.get(LoginLockout);
    const name = `other-tn-${run}@test.local`;
    // One address locks only itself, so the misses come from as many addresses as it takes.
    for (let miss = 0; miss < Number(process.env.LOGIN_NAME_MISSES ?? 30); miss += 1) {
      await lockout.missed(name, users.other.id, `192.0.2.${miss}`);
    }
    await lockout.clear(name, "192.0.2.0");
    // The lock tells the bell on the bus without waiting, so the sign-in never waits for a notice.
    for (let tries = 0; tries < 30 && (await rowsOf("admin", "ACCOUNT_LOCKED")).length === 0; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const [told] = await rowsOf("admin", "ACCOUNT_LOCKED");
    assert.equal(told?.subjectId, users.other.id);
    assert.equal((await rowsOf("engineer", "ACCOUNT_LOCKED")).length, 0);
    const shown = (await as("admin").get(`/notifications/${told.id}`)).body as { subject: { login: string } };
    assert.equal(shown.subject.login, name);
  });

  it("keeps each person to their own rows, offers only the kinds a role receives, and mutes news into the archive", async () => {
    const [theirsRow] = await rowsOf("admin", "BOARD_CARD").then(async (rows) => (rows.length ? rows : rowsOf("admin", "BOARD_OFFLINE")));
    assert.equal((await as("owner").get(`/notifications/${theirsRow.id}`)).status, 404);
    const skipped = await as("owner").post("/notifications/resolve").send({ ids: [theirsRow.id] });
    assert.deepEqual(skipped.body.skipped, [{ id: theirsRow.id, reason: "NOTICE_NOT_FOUND" }]);

    const both = (await as("owner").get("/notifications/preferences")).body as { kind: NoticeKind; channel: string; mutable: boolean; on: boolean }[];
    const offered = both.filter((one) => one.channel === "IN_APP");
    assert.deepEqual(offered.map((one) => one.kind).sort(), ["BOARD_CARD", "BOARD_GPS", "BOARD_OFFLINE", "BOARD_UPDATE", "CAPTURE_RETAKE", "SAMPLE_AGAIN", "SAMPLE_REQUEST"]);
    assert.equal(offered.find((one) => one.kind === "SAMPLE_REQUEST")?.mutable, false);
    assert.ok(offered.every((one) => one.on), "every kind starts on");
    assert.equal((await as("owner").post("/notifications/preferences").send({ kind: "SYSTEM_ALERT", channel: "IN_APP", on: false })).status, 404);
    const locked = await as("owner").post("/notifications/preferences").send({ kind: "BOARD_OFFLINE", channel: "IN_APP", on: false });
    assert.equal(locked.status, 409);
    assert.equal(locked.body.message, "NOTICE_CHANNEL_LOCKED");
    assert.equal((await as("owner").post("/notifications/preferences").send({ kind: "SAMPLE_AGAIN", channel: "IN_APP", on: false })).status, 200);

    const work = await db.boardWork.findFirstOrThrow({ where: { deviceId: mine }, orderBy: { openedAt: "asc" } });
    const speaker = await db.speaker.findFirstOrThrow({ where: { code: `tn_${run}` } });
    const session = await db.recordingSession.findFirstOrThrow({ where: { workId: work.id } });
    const sample = await db.sample.create({
      data: {
        source: "BOARD",
        sessionId: session.id,
        deviceId: mine,
        speakerId: speaker.id,
        phraseId: work.phraseIds[0],
        style: "NORMAL",
        take: 3,
        objectKey: `${speaker.code}/${session.id}/${randomUUID()}.wav`,
        sha256: randomBytes(32).toString("hex"),
        sizeBytes: 1,
        durationMs: 1000,
        rateHz: 16000,
        channels: 1,
        status: "REJECTED",
      },
    });
    await db.boardTake.create({ data: { sessionId: session.id, deviceId: mine, phraseId: work.phraseIds[0], style: "NORMAL", take: 3, seconds: 8, state: "RECORDED", sampleId: sample.id } });
    await app.get(EventEmitter2).emitAsync(SAMPLE_JUDGED, sample.id);
    const [muted] = await rowsOf("owner", "SAMPLE_AGAIN");
    assert.notEqual(muted.archivedAt, null, "a kind turned off still writes its row, put away");
    const archived = (await as("owner").get("/notifications?status=archived")).body.rows as { id: string }[];
    assert.ok(archived.some((one) => one.id === muted.id));
    assert.ok(!((await as("owner").get("/notifications?status=unread")).body.rows as { id: string }[]).some((one) => one.id === muted.id));

    const read = await as("owner").post("/notifications/read").send({ deviceId: mine });
    assert.equal(read.status, 200, read.text);
    assert.equal(read.body.unread, 0, "opening the board's page reads every row about it");
    assert.equal((await as("owner").post("/notifications/read").send({ all: true, ids: [muted.id] })).body.message, "SELECTION_INVALID");
    const notResolvable = await db.notification.findFirstOrThrow({ where: { userId: users.owner.id, kind: "SAMPLE_REQUEST" } });
    const refused = await as("owner").post("/notifications/resolve").send({ ids: [notResolvable.id] });
    assert.equal(refused.body.skipped[0].reason, "NOTICE_ITEM_NOT_RESOLVABLE");
  });

  it("moves a board's open work to its new owner when it changes hands", async () => {
    const now = new Date();
    await db.device.update({ where: { deviceId: mine }, data: { online: false, lastSeenAt: new Date(now.getTime() - 2 * MS_PER_HOUR) } });
    await sweep.sweep(now);
    const key = itemKey("BOARD_OFFLINE", mine);
    assert.ok((await holders(key)).includes("owner"));
    const handed = await as("engineer").patch(`/devices/${mine}`).send({ ownerId: users.other.id });
    assert.equal(handed.status, 200, handed.text);
    assert.deepEqual(await holders(key), ["admin", "engineer", "other"]);
    const [left] = await db.notification.findMany({ where: { userId: users.owner.id, item: { is: { key } } } });
    assert.notEqual(left.leftAt, null, "the last owner's row reads moved and counts nowhere");
    const listed = (await as("owner").get("/notifications?status=all")).body.rows as { id: string; subject: { hidden: boolean } }[];
    assert.equal(listed.find((one) => one.id === left.id)?.subject.hidden, true, "a board no longer theirs names nothing");
  });

  it("retention drops rows read long ago and keeps open work", async () => {
    const old = new Date(Date.now() - 400 * 24 * MS_PER_HOUR);
    const gone = await db.notification.create({
      data: { userId: users.engineer.id, kind: "BOARD_CLAIMED", subjectType: "DEVICE", subjectId: bench, deviceId: bench, dedupKey: `board-claimed:device:old-${run}`, readAt: old, createdAt: old },
    });
    const open = await db.noticeItem.findFirstOrThrow({ where: { key: itemKey("BOARD_OFFLINE", mine) } });
    const kept = await db.notification.findFirstOrThrow({ where: { itemId: open.id, userId: users.engineer.id } });
    await db.notification.update({ where: { id: kept.id }, data: { readAt: old } });
    await sweep.retain();
    assert.equal(await db.notification.count({ where: { id: gone.id } }), 0);
    assert.equal(await db.notification.count({ where: { id: kept.id } }), 1, "open work keeps its rows");
  });
});
