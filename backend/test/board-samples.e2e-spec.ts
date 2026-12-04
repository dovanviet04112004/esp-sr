import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import { CHUNK_FLAG_LATE, CHUNK_HEADER_BYTES, CHUNK_MAGIC_U32, CHUNK_VERSION } from "../src/common/generated/vision.js";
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

type Who = "engineer";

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
function noteChunk(file: Buffer, seq: number, flags = 0): Buffer {
  const header = Buffer.alloc(CHUNK_HEADER_BYTES);
  header.writeUInt32LE(CHUNK_MAGIC_U32, 0);
  header.writeUInt16LE(CHUNK_VERSION, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(1, 8);
  header.writeUInt16LE(flags, 10);
  header.writeUInt32LE(BOOT, 12);
  header.writeUInt32LE(seq, 16);
  header.writeUInt32LE(file.length, 20);
  header.writeUInt32LE(crc32(file), 24);
  return Buffer.concat([header, file]);
}

function sampleRecord(deviceId: string, seq: number, sampleId: string, file: Buffer | null, late = false): RecordPayload {
  return {
    capture: {
      deviceId,
      boot: BOOT,
      captureSeq: seq,
      mode: "SAMPLE",
      uptimeMs: 50_000 + seq,
      sentBoot: BOOT,
      sentUptimeMs: 53_000 + seq,
      late,
      imageBytes: 0,
      sent: false,
      saved: false,
      noteMs: file ? Math.round(((file.length - 44) / (RATE_HZ * 2)) * 1000) : 0,
      noteBytes: file?.length ?? 0,
      noteDropped: 0,
      noteSaved: file !== null,
      utcMs: 1764900000000,
      sampleId,
    },
  };
}

describe("samples recorded through a board's microphone (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const board = `sr-smp-${run}`;
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: unknown }[] = [];
  const objects = new Map<string, Buffer>();
  const asked: string[] = [];
  let speakerId = "";
  let speakerCode = "";
  const phraseIds: string[] = [];
  let seq = 200;

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const orders = () => sent.filter((one) => one.topic === "cmd").map((one) => one.payload as DeviceCmdPayload);
  const acks = () => sent.filter((one) => one.topic === "ack").map((one) => one.payload as { boot: number; captureSeq: number });
  const up = (topic: "note" | "record" | "event", body: Buffer | object) =>
    mqtt.ingest(`sr/${board}/up/${topic}`, Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)), false, new Date());
  // The board's side of one take: the WAV on up/note, then the record, as svc_capture sends them.
  const record = async (sampleId: string, file: Buffer | null, late = false) => {
    const name = (seq += 1);
    if (file) {
      await up("note", noteChunk(file, name, late ? CHUNK_FLAG_LATE : 0));
    }
    await up("record", sampleRecord(board, name, sampleId, file, late));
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
    process.env.QUEUE_PREFIX = `t14${run}`;
    process.env.SAMPLE_STYLES = "NORMAL,FAR";
    process.env.SAMPLE_TAKES = "1";
    process.env.SAMPLE_MAX_SECONDS = "8";
    process.env.SAMPLE_BOARD_SLACK_SECONDS = "20";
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
    for (const [who, role] of [["engineer", "ENGINEER"]] as [Who, Role][]) {
      const email = `${who}-smp-${run}@test.local`;
      const user = await db.user.create({ data: { email, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
    await db.device.create({ data: { deviceId: board, status: "ACTIVE", online: true, chip: "esp32s3", board: "C" } });
    const consent = { purposes: ["TRAINING", "EVALUATION"], scope: "Thu câu qua board", signedOn: "2026-01-01" };
    const speaker = await as("engineer")
      .post("/api/speakers")
      .send({ name: `Cúc ${run}`, region: "NAM", consent });
    assert.equal(speaker.status, 200, speaker.text);
    speakerId = speaker.body.id as string;
    speakerCode = speaker.body.code as string;
    for (const text of [`trợ lý ${run}`, `bật đèn ${run}`]) {
      const made = await as("engineer")
        .post("/api/phrases")
        .send({ text, kind: text.startsWith("trợ") ? "WAKE" : "COMMAND", ...(text.startsWith("bật") ? { commandId: `den_${run}` } : {}) });
      assert.equal(made.status, 200, made.text);
      phraseIds.push(made.body.id as string);
    }
  });

  after(async () => {
    await db.boardTake.deleteMany({ where: { deviceId: board } });
    await db.sample.deleteMany({ where: { speakerId } });
    await db.recordingSession.deleteMany({ where: { speakerId } });
    await db.consent.deleteMany({ where: { speakerId } });
    await db.speaker.deleteMany({ where: { id: speakerId } });
    await db.phrase.deleteMany({ where: { id: { in: phraseIds } } });
    await db.captureArrival.deleteMany({ where: { deviceId: board } });
    await db.deviceEvent.deleteMany({ where: { deviceId: board } });
    await db.device.deleteMany({ where: { deviceId: board } });
    const ids = Object.values(users).map((one) => one.id);
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  let sessionId = "";

  it("records a slot on the board and keeps its WAV as a BOARD sample of the take, out of the captures bucket", async () => {
    const opened = await as("engineer").post("/api/recording/sessions").send({ speakerId, phraseIds, deviceId: board });
    assert.equal(opened.status, 200, opened.text);
    assert.equal(opened.body.source, "BOARD");
    assert.deepEqual(opened.body.device, { deviceId: board, name: null, online: true });
    sessionId = opened.body.id as string;
    const slot = { phraseId: phraseIds[0], style: "NORMAL", take: 1 };
    const take = await as("engineer").post(`/api/recording/sessions/${sessionId}/board-takes`).send(slot);
    assert.equal(take.status, 200, take.text);
    assert.equal(take.body.state, "ASKED");
    assert.deepEqual(orders().at(-1), { op: "RECORD_SAMPLE", sampleId: take.body.id, seconds: 8 });
    const busy = await as("engineer")
      .post(`/api/recording/sessions/${sessionId}/board-takes`)
      .send({ ...slot, style: "FAR" });
    assert.equal(busy.status, 409);
    assert.equal(busy.body.message, "BOARD_BUSY", "one take runs on a board at a time");

    const file = wav(1.2);
    const name = await record(take.body.id as string, file);
    const sample = await db.sample.findFirstOrThrow({ where: { sessionId } });
    assert.deepEqual(
      [sample.source, sample.deviceId, sample.phraseId, sample.style, sample.take, sample.sizeBytes, sample.durationMs],
      ["BOARD", board, phraseIds[0], "NORMAL", 1, file.length, 1200],
    );
    assert.equal(sample.objectKey, `${speakerCode}/${sessionId}/${sample.id}.wav`);
    assert.ok(objects.get(`samples/${sample.objectKey}`)?.equals(file), "the WAV lands under the speaker's code");
    assert.deepEqual(
      [...objects.keys()].filter((key) => key.startsWith("captures/")),
      [],
      "the captures copy is gone",
    );
    assert.equal(await db.captureArrival.count({ where: { deviceId: board } }), 0);
    assert.equal(await db.capture.count({ where: { deviceId: board } }), 0, "a sample is never a capture");
    assert.deepEqual(acks().at(-1), { boot: BOOT, captureSeq: name });
    assert.deepEqual(asked, [sample.id], "the sample goes to the check queue");
    const read = await as("engineer").get(`/api/recording/sessions/${sessionId}`);
    assert.equal(read.body.boardTake.state, "RECORDED");
    assert.equal(read.body.boardTake.sampleId, sample.id);
    assert.equal((read.body.slots as { sample: { id: string } | null }[])[0].sample?.id, sample.id);

    const again = await record(take.body.id as string, file, true);
    assert.equal(await db.sample.count({ where: { sessionId } }), 1, "a resend keeps nothing more");
    assert.deepEqual(acks().at(-1), { boot: BOOT, captureSeq: again }, "and is acked so the board drops its mark");
  });

  it("fails a take on the board's ERROR, and refuses an offline board or a browser session", async () => {
    const slot = { phraseId: phraseIds[1], style: "NORMAL", take: 1 };
    const take = await as("engineer").post(`/api/recording/sessions/${sessionId}/board-takes`).send(slot);
    assert.equal(take.status, 200, take.text);
    await up("event", { deviceId: board, seq: 0, kind: "ERROR", code: "SAMPLE_UNSUPPORTED" });
    const failed = await db.boardTake.findUniqueOrThrow({ where: { id: take.body.id as string } });
    assert.deepEqual([failed.state, failed.reason], ["FAILED", "SAMPLE_UNSUPPORTED"]);
    await up("event", { deviceId: board, seq: 0, kind: "ERROR", code: "SPEAKER_BUSY" });

    await db.device.update({ where: { deviceId: board }, data: { online: false } });
    const offline = await as("engineer").post(`/api/recording/sessions/${sessionId}/board-takes`).send(slot);
    assert.equal(offline.status, 409);
    assert.equal(offline.body.message, "DEVICE_OFFLINE");
    await db.device.update({ where: { deviceId: board }, data: { online: true } });

    const browser = await as("engineer").post("/api/recording/sessions").send({ speakerId, phraseIds });
    const refused = await as("engineer").post(`/api/recording/sessions/${browser.body.id}/board-takes`).send(slot);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.message, "SESSION_NOT_BOARD");
    const unknown = await as("engineer")
      .post("/api/recording/sessions")
      .send({ speakerId, phraseIds, deviceId: `sr-none-${run}` });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.message, "DEVICE_NOT_FOUND");
  });

  it("keeps a late sample of a missed take only while its slot is free, and acks what no take waits for", async () => {
    const slot = { phraseId: phraseIds[1], style: "FAR", take: 1 };
    const take = await as("engineer").post(`/api/recording/sessions/${sessionId}/board-takes`).send(slot);
    assert.equal(take.status, 200, take.text);
    await db.boardTake.updateMany({ where: { sessionId, id: { not: take.body.id as string } }, data: { askedAt: new Date(Date.now() - 120_000) } });
    await db.boardTake.update({ where: { id: take.body.id as string }, data: { askedAt: new Date(Date.now() - 60_000) } });
    const read = await as("engineer").get(`/api/recording/sessions/${sessionId}`);
    assert.equal(read.body.boardTake.state, "MISSED", "past its seconds and the slack");

    const retry = await as("engineer").post(`/api/recording/sessions/${sessionId}/board-takes`).send(slot);
    assert.equal(retry.status, 200, "a missed take frees the board");
    await record(retry.body.id as string, wav(0.8));
    await record(take.body.id as string, wav(0.9), true);
    const late = await db.boardTake.findUniqueOrThrow({ where: { id: take.body.id as string } });
    assert.deepEqual([late.state, late.reason], ["FAILED", "SLOT_TAKEN"], "the slot holds the retake");
    assert.equal(await db.sample.count({ where: { sessionId, phraseId: slot.phraseId, style: "FAR" } }), 1);

    const before = await db.sample.count({ where: { sessionId } });
    const name = await record("console", wav(0.5));
    assert.equal(await db.sample.count({ where: { sessionId } }), before, "cam shot SAMPLE keeps nothing");
    assert.deepEqual(acks().at(-1), { boot: BOOT, captureSeq: name });
    assert.deepEqual(
      [...objects.keys()].filter((key) => key.startsWith("captures/")),
      [],
    );
  });
});
