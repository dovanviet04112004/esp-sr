import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import type { DeviceCmdPayload } from "../src/common/generated/device_cmd.js";
import type { RecordPayload } from "../src/common/generated/record.js";
import type { SamplePlanPayload } from "../src/common/generated/sample_plan.js";
import type { SampleResultPayload } from "../src/common/generated/sample_result.js";
import { CHUNK_HEADER_BYTES, CHUNK_MAGIC_U32, CHUNK_VERSION } from "../src/common/generated/vision.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { CapturesModule } from "../src/modules/captures/captures.module.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";
import { RecordingModule } from "../src/modules/recording/recording.module.js";
import { SamplesService } from "../src/modules/samples/samples.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const RATE_HZ = 16000;
const BOOT = 9;

type Who = "engineer" | "owner" | "other";

// What board C's svc_note writes: the canonical 44-byte header, 16 kHz, mono, 16 bit.
function wav(seconds: number): Buffer {
  const samples = Math.round(seconds * RATE_HZ);
  const file = Buffer.alloc(44 + samples * 2);
  file.write("RIFF", 0, "ascii");
  file.writeUInt32LE(36 + samples * 2, 4);
  file.write("WAVEfmt ", 8, "ascii");
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(RATE_HZ, 24);
  file.writeUInt32LE(RATE_HZ * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36, "ascii");
  file.writeUInt32LE(samples * 2, 40);
  for (let at = 0; at < samples; at++) {
    file.writeInt16LE(Math.round(8000 * Math.sin(at / 9)), 44 + at * 2);
  }
  return file;
}

/** One chunk of a whole file on up/note, as net_mqtt_publish_chunks lays it out. */
function noteChunk(file: Buffer, seq: number): Buffer {
  const header = Buffer.alloc(CHUNK_HEADER_BYTES);
  header.writeUInt32LE(CHUNK_MAGIC_U32, 0);
  header.writeUInt16LE(CHUNK_VERSION, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(1, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt32LE(BOOT, 12);
  header.writeUInt32LE(seq, 16);
  header.writeUInt32LE(file.length, 20);
  header.writeUInt32LE(crc32(file), 24);
  return Buffer.concat([header, file]);
}

function sampleRecord(deviceId: string, seq: number, sampleId: string, file: Buffer): RecordPayload {
  return {
    capture: {
      deviceId,
      boot: BOOT,
      captureSeq: seq,
      mode: "SAMPLE",
      uptimeMs: 50_000 + seq,
      sentBoot: BOOT,
      sentUptimeMs: 53_000 + seq,
      late: false,
      imageBytes: 0,
      sent: false,
      saved: false,
      noteMs: Math.round(((file.length - 44) / (RATE_HZ * 2)) * 1000),
      noteBytes: file.length,
      noteDropped: 0,
      noteSaved: true,
      utcMs: 1764900000000,
      sampleId,
    },
  };
}

function journalRecord(deviceId: string, seq: number, file: Buffer, utcMs: number): RecordPayload {
  const { sampleId: _, ...capture } = sampleRecord(deviceId, seq, "", file).capture;
  return { capture: { ...capture, mode: "JOURNAL", utcMs } };
}

describe("recording work given to boards and done on their own page (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const board = `sr-smp-${run}`;
  const boardB = `sr-smb-${run}`;
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: unknown }[] = [];
  const objects = new Map<string, Buffer>();
  const asked: string[] = [];
  const speakers: { id: string; code: string }[] = [];
  const phraseIds: string[] = [];
  const shelved: string[] = [];
  let seq = 200;

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(path).set("Authorization", `Bearer ${users[who].token}`),
    delete: (path: string) => request(app.getHttpServer()).delete(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const plans = () => sent.filter((one) => one.topic === "sample_plan" && one.deviceId === board).map((one) => one.payload as SamplePlanPayload);
  const results = () => sent.filter((one) => one.topic === "sample_result").map((one) => one.payload as SampleResultPayload);
  const orders = (deviceId: string) =>
    sent.filter((one) => one.topic === "cmd" && one.deviceId === deviceId).map((one) => one.payload as DeviceCmdPayload);
  const acks = () => sent.filter((one) => one.topic === "ack").map((one) => one.payload as { boot: number; captureSeq: number });
  const up = (deviceId: string, topic: "note" | "record" | "status", body: Buffer | object) =>
    mqtt.ingest(`sr/${deviceId}/up/${topic}`, Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)), false, new Date());
  // The board's side of one take: the WAV on up/note, then the record, as svc_capture sends them.
  const record = async (takeId: string, file: Buffer) => {
    const name = (seq += 1);
    await up(board, "note", noteChunk(file, name));
    await up(board, "record", sampleRecord(board, name, takeId, file));
    return name;
  };
  const stubStore = (minio: MinioService) => {
    minio.store = async (bucket, key, bytes) => {
      objects.set(`${bucket}/${key}`, Buffer.from(bytes));
    };
    minio.remove = async (bucket, keys) => {
      for (const key of keys) {
        objects.delete(`${bucket}/${key}`);
      }
    };
    minio.read = async (bucket, key) => {
      const held = objects.get(`${bucket}/${key}`);
      return held ? Readable.from([held]) : null;
    };
  };

  before(async () => {
    process.env.QUEUE_PREFIX = `t25${run}`;
    process.env.SAMPLE_STYLES = "NORMAL,FAR";
    process.env.SAMPLE_TAKES = "1";
    process.env.SAMPLE_MAX_SECONDS = "8";
    process.env.RECORDING_BOARDS = "C";
    void validateEnv();
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    mqtt.send = async (topic, deviceId, payload) => {
      sent.push({ topic, deviceId, payload });
    };
    // Stores in memory and a check queue that only notes the ask: the suite never writes the live MinIO or asr.
    stubStore(app.select(CapturesModule).get(MinioService, { strict: true }));
    stubStore(app.select(RecordingModule).get(MinioService, { strict: true }));
    app.get(SamplesService).ask = async (id: string) => {
      asked.push(id);
    };
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { engineer: "ENGINEER", owner: "USER", other: "USER" };
    for (const [who, role] of Object.entries(roles) as [Who, Role][]) {
      const email = `${who}-smp-${run}@test.local`;
      const phone = role === "USER" ? `08${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
    await db.device.createMany({
      data: [
        { deviceId: board, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.owner.id },
        { deviceId: boardB, status: "ACTIVE", online: true, chip: "esp32s3", board: "B" },
      ],
    });
    const consent = { purposes: ["TRAINING", "EVALUATION"], scope: "Thu câu qua board" };
    for (const [name, signedOn, expiresOn] of [
      [`An ${run}`, "2026-01-01", undefined],
      [`Bình ${run}`, "2026-01-01", undefined],
      [`Cúc ${run}`, "2020-01-01", "2021-01-01"],
    ] as const) {
      const made = await as("engineer")
        .post("/api/speakers")
        .send({ name, region: "NAM", consent: { ...consent, signedOn, ...(expiresOn ? { expiresOn } : {}) } });
      assert.equal(made.status, 200, made.text);
      speakers.push({ id: made.body.id as string, code: made.body.code as string });
    }
    for (const [text, kind] of [
      [`trợ lý ${run}`, "WAKE"],
      [`bật đèn ${run}`, "COMMAND"],
    ] as const) {
      const made = await as("engineer")
        .post("/api/phrases")
        .send({ text, kind, ...(kind === "COMMAND" ? { commandId: `den_${run}` } : {}) });
      assert.equal(made.status, 200, made.text);
      phraseIds.push(made.body.id as string);
    }
    // The work takes every active phrase: the others of the database sit out this suite and come back after it.
    const others = await db.phrase.findMany({ where: { active: true, id: { notIn: phraseIds } }, select: { id: true } });
    shelved.push(...others.map((one) => one.id));
    await db.phrase.updateMany({ where: { id: { in: shelved } }, data: { active: false } });
  });

  after(async () => {
    await db.phrase.updateMany({ where: { id: { in: shelved } }, data: { active: true } });
    const ids = speakers.map((one) => one.id);
    await db.boardTake.deleteMany({ where: { deviceId: board } });
    await db.sample.deleteMany({ where: { speakerId: { in: ids } } });
    await db.recordingSession.deleteMany({ where: { speakerId: { in: ids } } });
    await db.consent.deleteMany({ where: { speakerId: { in: ids } } });
    await db.speaker.deleteMany({ where: { id: { in: ids } } });
    await db.phrase.deleteMany({ where: { id: { in: phraseIds } } });
    await db.captureArrival.deleteMany({ where: { deviceId: board } });
    await db.deviceEvent.deleteMany({ where: { deviceId: { in: [board, boardB] } } });
    await db.deviceSnapshot.deleteMany({ where: { deviceId: { in: [board, boardB] } } });
    const people = Object.values(users).map((one) => one.id);
    await db.notification.deleteMany({ where: { userId: { in: people } } });
    await db.device.deleteMany({ where: { deviceId: { in: [board, boardB] } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: people } } });
    await db.user.deleteMany({ where: { id: { in: people } } });
    await app.close();
  });

  it("gives people with a valid consent work on a board, leaves out the others with why, and tells the board and its owner", async () => {
    const all = speakers.map((one) => one.id);
    const preview = await as("engineer").post("/api/recording/sessions/assign").send({ speakerIds: all, deviceId: board, dryRun: true });
    assert.equal(preview.status, 200, preview.text);
    assert.deepEqual(
      (preview.body.assigned as { code: string }[]).map((one) => one.code),
      [speakers[0].code, speakers[1].code],
    );
    assert.deepEqual(
      (preview.body.skipped as { code: string; reason: string }[]).map((one) => [one.code, one.reason]),
      [[speakers[2].code, "CONSENT_MISSING"]],
    );
    assert.deepEqual(
      [preview.body.phrases, (preview.body.styles as string[]).length, preview.body.takes, preview.body.perPerson],
      [2, 2, 1, 4],
      "two phrases, two styles, one take: four takes each",
    );
    assert.equal(preview.body.wake + preview.body.commands, preview.body.phrases);
    assert.equal(plans().length, 0, "a preview gives nothing");
    const empty = await as("engineer").post("/api/recording/sessions/assign").send({ speakerIds: [], deviceId: board, dryRun: true });
    assert.equal(empty.status, 200, empty.text);
    assert.equal(empty.body.phrases, preview.body.phrases, "the phrases show before anyone is picked");
    const nobody = await as("engineer").post("/api/recording/sessions/assign").send({ speakerIds: [], deviceId: board });
    assert.deepEqual([nobody.status, nobody.body.message, nobody.body.fields], [400, "VALIDATION_FAILED", ["speakerIds"]]);
    const chosen = await as("engineer")
      .post("/api/recording/sessions/assign")
      .send({ speakerIds: all, deviceId: board, dryRun: true, styles: ["HIGH_PITCH", "NEAR"], takes: 2 });
    assert.deepEqual(
      [chosen.body.styles, chosen.body.takes, chosen.body.perPerson, chosen.body.perPersonSeconds],
      [["HIGH_PITCH", "NEAR"], 2, 8, 80],
      "the styles and takes picked, two phrases × two styles × two takes",
    );
    const unknown = await as("engineer").post("/api/recording/sessions/assign").send({ speakerIds: all, deviceId: board, dryRun: true, styles: ["SHOUT"] });
    assert.equal(unknown.status, 400);

    const given = await as("engineer").post("/api/recording/sessions/assign").send({ speakerIds: all, deviceId: board });
    assert.equal(given.status, 200, given.text);
    const plan = plans().at(-1);
    assert.ok(plan);
    assert.deepEqual(
      plan.people.map((one) => one.code),
      [speakers[0].code, speakers[1].code],
    );
    assert.equal(plan.items.length, 8, "four open slots of each person");
    assert.deepEqual(
      plan.items.filter((one) => one.person === 0).map((one) => one.style),
      ["NORMAL", "NORMAL", "FAR", "FAR"],
      "every phrase in one style before the next, so a person moves only when the style changes",
    );
    assert.equal(plan.seconds, 8);
    assert.deepEqual([...new Set(plan.items.map((one) => one.person))], [0, 1]);
    assert.equal(await db.notification.count({ where: { userId: users.owner.id, kind: "SAMPLE_REQUEST" } }), 1, "the owner hears of it");

    const again = await as("engineer")
      .post("/api/recording/sessions/assign")
      .send({ speakerIds: [speakers[0].id], deviceId: board });
    assert.deepEqual(
      (again.body.skipped as { reason: string }[]).map((one) => one.reason),
      ["ALREADY_ON_BOARD"],
    );
    const noPage = await as("engineer")
      .post("/api/recording/sessions/assign")
      .send({ speakerIds: [speakers[0].id], deviceId: boardB });
    assert.equal(noPage.status, 409);
    assert.equal(noPage.body.message, "BOARD_NO_PAGE");
    assert.equal((await as("owner").post("/api/recording/sessions/assign").send({ speakerIds: all, deviceId: board })).status, 403);
  });

  it("keeps a sample the board's page recorded for a slot, judges it down to the page, and opens the slot again", async () => {
    const before = plans().at(-1);
    assert.ok(before);
    const first = before.items[0];
    const file = wav(1.2);
    const name = await record(first.takeId, file);
    const sample = await db.sample.findFirstOrThrow({ where: { deviceId: board } });
    assert.deepEqual([sample.source, sample.speakerId, sample.durationMs], ["BOARD", speakers[0].id, 1200]);
    assert.ok(objects.get(`samples/${sample.objectKey}`)?.equals(file));
    assert.deepEqual(
      [...objects.keys()].filter((key) => key.startsWith("captures/")),
      [],
      "the captures copy is gone",
    );
    assert.deepEqual(acks().at(-1), { boot: BOOT, captureSeq: name });
    assert.deepEqual(asked, [sample.id]);
    const afterKeep = plans().at(-1);
    assert.ok(afterKeep && afterKeep.version > before.version);
    assert.equal(
      afterKeep.items.some((one) => one.takeId === first.takeId),
      false,
      "a slot being checked leaves the work",
    );

    await db.sample.update({ where: { id: sample.id }, data: { status: "REJECTED", reason: "WRONG_WORDS", heard: "bật quạt" } });
    await app.get(SamplesService).judged(sample.id);
    assert.deepEqual(results().at(-1), { takeId: first.takeId, verdict: "REJECTED", reason: "WRONG_WORDS", heard: "bật quạt" });
    const reopened = plans()
      .at(-1)
      ?.items.find((one) => one.again);
    assert.ok(reopened, "the turned-down slot comes back marked to record again");
    assert.notEqual(reopened.takeId, first.takeId, "with a take of its own");

    await record(first.takeId, file);
    assert.equal(await db.sample.count({ where: { deviceId: board } }), 1, "a resend keeps nothing more");
    const strayed = await record("console", wav(0.5));
    assert.deepEqual(acks().at(-1), { boot: BOOT, captureSeq: strayed }, "what no slot waits for is acked all the same");
    assert.equal(await db.sample.count({ where: { deviceId: board } }), 1);
  });

  it("takes a person off a board's work once their consent is revoked", async () => {
    const consent = await db.consent.findFirstOrThrow({ where: { speakerId: speakers[1].id } });
    const revoked = await as("engineer").post(`/api/speakers/${speakers[1].id}/consents/${consent.id}/revoke`);
    assert.equal(revoked.status, 200, revoked.text);
    assert.deepEqual(
      plans()
        .at(-1)
        ?.people.map((one) => one.code),
      [speakers[0].code],
    );
  });

  it("gives the board's settings a password once the board is online, and a new one to its owner on request", async () => {
    await up(board, "status", { deviceId: board, state: "ONLINE", fw: "0.2.0", chip: "esp32s3", board: "C", ip: "192.168.1.23" });
    const device = await db.device.findUniqueOrThrow({ where: { deviceId: board } });
    assert.equal(device.ip, "192.168.1.23");
    assert.match(device.webPin ?? "", /^\d{6}$/);
    assert.deepEqual(orders(board).at(-1), { op: "SET_CONFIG", key: "web/pin", value: Number(device.webPin) });
    assert.equal(device.webPinSent, true);

    const renewed = await as("owner").post(`/api/devices/${board}/web-pin`);
    assert.equal(renewed.status, 200, renewed.text);
    assert.match(renewed.body.pin as string, /^\d{6}$/);
    assert.equal(renewed.body.sent, true);
    assert.deepEqual(orders(board).at(-1), { op: "SET_CONFIG", key: "web/pin", value: Number(renewed.body.pin) });
    assert.equal((await as("other").post(`/api/devices/${board}/web-pin`)).status, 404, "another person's board answers as missing");
    const shown = await as("owner").get(`/api/devices/${board}`);
    assert.equal(shown.body.webPin, renewed.body.pin);

    const sent = orders(board).length;
    await up(board, "status", { deviceId: board, state: "OFFLINE" });
    await up(board, "status", { deviceId: board, state: "ONLINE", fw: "0.2.1", chip: "esp32s3", board: "C", ip: "192.168.1.23" });
    const pins = orders(board).slice(sent).filter((one) => one.op === "SET_CONFIG");
    assert.deepEqual(pins, [{ op: "SET_CONFIG", key: "web/pin", value: Number(renewed.body.pin) }], "a board back online gets its PIN once more");
  });

  it("keeps a board with no owner without a password, gives each new owner a new one, and takes it back with the owner", async () => {
    const lone = `sr-sml-${run}`;
    await db.device.create({ data: { deviceId: lone, status: "ACTIVE", board: "C" } });
    const pinsOf = () => orders(lone).filter((one) => one.op === "SET_CONFIG");
    await up(lone, "status", { deviceId: lone, state: "ONLINE", fw: "0.2.1", chip: "esp32s3", board: "C", ip: "192.168.1.24" });
    assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId: lone } })).webPin, null);
    assert.deepEqual(pinsOf(), [{ op: "SET_CONFIG", key: "web/pin", value: 0 }], "no owner: the board is told it has no password");
    const refused = await as("engineer").post(`/api/devices/${lone}/web-pin`);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.message, "BOARD_NO_OWNER");

    const given = await as("engineer").patch(`/api/devices/${lone}`).send({ ownerId: users.owner.id });
    assert.equal(given.status, 200, given.text);
    const owned = await db.device.findUniqueOrThrow({ where: { deviceId: lone } });
    assert.match(owned.webPin ?? "", /^\d{6}$/);
    assert.deepEqual(pinsOf().at(-1), { op: "SET_CONFIG", key: "web/pin", value: Number(owned.webPin) });

    const handed = await as("engineer").patch(`/api/devices/${lone}`).send({ ownerId: users.other.id });
    assert.equal(handed.status, 200, handed.text);
    const second = await db.device.findUniqueOrThrow({ where: { deviceId: lone } });
    assert.match(second.webPin ?? "", /^\d{6}$/);
    assert.notEqual(second.webPin, owned.webPin, "a new owner gets a PIN the last one never saw");
    assert.deepEqual(pinsOf().at(-1), { op: "SET_CONFIG", key: "web/pin", value: Number(second.webPin) });

    const taken = await as("engineer").patch(`/api/devices/${lone}`).send({ ownerId: null });
    assert.equal(taken.status, 200, taken.text);
    assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId: lone } })).webPin, null);
    assert.deepEqual(pinsOf().at(-1), { op: "SET_CONFIG", key: "web/pin", value: 0 }, "the owner gone, the board's page is the first run again");
  });

  it("hands a board over: each owner keeps what it did for them, a late capture goes to whoever held it then, its voices go", async () => {
    const handed = `sr-smh-${run}`;
    await db.device.create({ data: { deviceId: handed, status: "ACTIVE", board: "C" } });
    const journal = async (seqNo: number, utcMs: number) => {
      const file = wav(1);
      await up(handed, "note", noteChunk(file, seqNo));
      await up(handed, "record", journalRecord(handed, seqNo, file, utcMs));
    };
    const idOf = async (seqNo: number) =>
      (await db.capture.findFirstOrThrow({ where: { deviceId: handed, captureSeq: BigInt(seqNo) }, select: { id: true } })).id;
    const listed = async (who: Who) => {
      const page = await as(who).get(`/api/captures?deviceId=${handed}`);
      assert.equal(page.status, 200, page.text);
      return (page.body.rows as { id: string }[]).map((one) => one.id).sort();
    };

    assert.equal((await as("engineer").patch(`/api/devices/${handed}`).send({ ownerId: users.owner.id })).status, 200);
    const whileA = Date.now();
    await journal(901, whileA);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await as("engineer").patch(`/api/devices/${handed}`).send({ ownerId: users.other.id })).status, 200);
    await journal(902, Date.now());
    await journal(903, whileA + 1);
    await mqtt.ingest(`sr/${handed}/up/event`, Buffer.from(JSON.stringify({ deviceId: handed, seq: 1, kind: "WAKE", scorePermille: 900 })), false);

    assert.deepEqual(await listed("owner"), [await idOf(901), await idOf(903)].sort(), "A keeps A's captures, the late one too");
    assert.deepEqual(await listed("other"), [await idOf(902)], "B sees only what came under B");
    const voices = sent.filter((one) => one.topic === "speakers" && one.deviceId === handed).map((one) => one.payload as { check: boolean; speakers: unknown[] });
    assert.ok(voices.length >= 2 && voices.every((one) => one.speakers.length === 0 && !one.check), "each hand-over drops the board's voices");
    const detail = await as("other").get(`/api/devices/${handed}`);
    assert.equal(detail.status, 200, detail.text);
    assert.equal((detail.body.events as unknown[]).length, 1);
    assert.equal((await as("owner").get(`/api/devices/${handed}`)).status, 404, "the last owner no longer reaches the board");
  });

  it("keeps a board's recorders: work given adds them, consentless ones stay out, taking one off ends their work, a hand-over clears them", async () => {
    const listed = (who: Who) => as(who).get(`/api/devices/${board}/recorders`);
    const before = await listed("engineer");
    assert.equal(before.status, 200, before.text);
    assert.ok((before.body as { speaker: { code: string } }[]).some((one) => one.speaker.code === speakers[1].code), "work given put them on the list");
    assert.equal((await listed("owner")).status, 200, "the owner reads the list");
    assert.equal((await listed("other")).status, 404);
    const consentless = await as("engineer").post("/api/recording/sessions/assign").send({ speakerIds: [speakers[2].id], deviceId: board });
    assert.deepEqual((consentless.body.skipped as { reason: string }[]).map((one) => one.reason), ["CONSENT_MISSING"]);
    assert.ok(!((await listed("engineer")).body as { speaker: { code: string } }[]).some((one) => one.speaker.code === speakers[2].code), "no work, no place on the list");
    assert.equal((await as("owner").post("/api/recording/sessions/assign").send({ speakerIds: [speakers[1].id], deviceId: board })).status, 403, "the owner only looks");
    const first = ((await listed("engineer")).body as { speaker: { code: string }; sessionId: string | null; nextStyle: string | null }[]).find((one) => one.speaker.code === speakers[0].code);
    assert.ok(first?.sessionId && ["NORMAL", "FAR"].includes(first.nextStyle ?? ""), "the card says which style a person is at");

    const off = await as("engineer").delete(`/api/devices/${board}/recorders/${speakers[1].id}`);
    assert.equal(off.status, 204, off.text);
    assert.equal(await db.recordingSession.count({ where: { deviceId: board, speakerId: speakers[1].id, closedAt: null } }), 0, "their work there ended");
    assert.equal((await as("engineer").delete(`/api/devices/${board}/recorders/${speakers[1].id}`)).status, 404);

    const back = await as("engineer").post("/api/recording/sessions/assign").send({ speakerIds: [speakers[1].id], deviceId: board });
    assert.deepEqual((back.body.skipped as { reason: string }[]).map((one) => one.reason), ["CONSENT_MISSING"], "a revoked consent keeps them off");
    const kept = ((await listed("engineer")).body as { speaker: { code: string }; consent: string }[]).find((one) => one.speaker.code === speakers[0].code);
    assert.equal(kept?.consent, "VALID");
    assert.equal((await as("engineer").patch(`/api/devices/${board}`).send({ ownerId: users.other.id })).status, 200);
    assert.deepEqual((await listed("engineer")).body, [], "the hand-over cleared the list");
    assert.equal(await db.recordingSession.count({ where: { deviceId: board, source: "BOARD", closedAt: null } }), 0);
  });
});
