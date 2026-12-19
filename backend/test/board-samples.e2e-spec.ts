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
import type { RecorderAnswerPayload } from "../src/common/generated/recorder_answer.js";
import type { RecorderAskPayload } from "../src/common/generated/recorder_ask.js";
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
  const boardFull = `sr-smf-${run}`;
  const boardLone = `sr-smo-${run}`;
  const lone = `sr-sml-${run}`;
  const handed = `sr-smh-${run}`;
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: unknown }[] = [];
  const objects = new Map<string, Buffer>();
  const asked: string[] = [];
  const speakers: { id: string; code: string }[] = [];
  const phraseIds: string[] = [];
  let wakeId = "";
  let commandId = "";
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
  const up = (deviceId: string, topic: "note" | "record" | "status" | "recorder" | "event", body: Buffer | object, retained = false) =>
    mqtt.ingest(`sr/${deviceId}/up/${topic}`, Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)), retained, new Date());
  const answers = (deviceId: string) =>
    sent.filter((one) => one.topic === "recorder_answer" && one.deviceId === deviceId).map((one) => one.payload as RecorderAnswerPayload);
  const rosters = (deviceId: string) =>
    sent
      .filter((one) => one.topic === "speakers" && one.deviceId === deviceId)
      .map((one) => one.payload as { check: boolean; speakers: { id: string; name: string }[] });
  // A new page PIN from the web, answered as the board would once the order is out: a CONFIG event, a refusal, or nothing.
  const renew = async (deviceId: string, answer?: { kind: "CONFIG" | "ERROR"; code: string }) => {
    const before = orders(deviceId).length;
    const pending = as("owner")
      .post(`/api/devices/${deviceId}/web-pin`)
      .then((res) => res);
    for (let waited = 0; orders(deviceId).length === before && waited < 2000; waited += 20) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (answer && orders(deviceId).length > before) {
      seq += 1;
      await up(deviceId, "event", { deviceId, seq, ...answer });
    }
    return pending;
  };
  // The owner changes the board's people in its Settings; the board passes each ask on as svc_web builds it.
  const person = async (deviceId: string, ask: RecorderAskPayload) => {
    const before = answers(deviceId).length;
    await up(deviceId, "recorder", ask);
    const answer = answers(deviceId).at(-1);
    assert.ok(answer && answers(deviceId).length === before + 1, `an answer to ${ask.op} ${ask.name ?? ask.code}`);
    if (answer.code) {
      const made = await db.speaker.findUniqueOrThrow({ where: { code: answer.code }, select: { id: true, code: true } });
      if (!speakers.some((one) => one.id === made.id)) {
        speakers.push(made);
      }
    }
    return answer;
  };
  const add = (deviceId: string, ask: Omit<RecorderAskPayload, "op"> & { name: string }) =>
    person(deviceId, { op: "ADD", gender: "FEMALE", region: "NAM", consent: true, ...ask });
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
    process.env.CONFIG_ANSWER_SECONDS = "1";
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
        { deviceId: boardB, status: "ACTIVE", online: true, chip: "esp32s3", board: "B", ownerId: users.owner.id },
        { deviceId: boardFull, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.owner.id },
        { deviceId: boardLone, status: "ACTIVE", online: true, chip: "esp32s3", board: "C" },
      ],
    });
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
    [wakeId, commandId] = phraseIds;
  });

  after(async () => {
    const ids = speakers.map((one) => one.id);
    await db.boardTake.deleteMany({ where: { deviceId: { in: [board, boardFull, boardLone] } } });
    await db.sample.deleteMany({ where: { speakerId: { in: ids } } });
    await db.recordingSession.deleteMany({ where: { speakerId: { in: ids } } });
    await db.consent.deleteMany({ where: { speakerId: { in: ids } } });
    await db.speaker.deleteMany({ where: { id: { in: ids } } });
    await db.phrase.deleteMany({ where: { OR: [{ id: { in: phraseIds } }, { text: { endsWith: run } }] } });
    await db.captureArrival.deleteMany({ where: { deviceId: board } });
    await db.deviceEvent.deleteMany({ where: { deviceId: { in: [board, boardB] } } });
    await db.deviceSnapshot.deleteMany({ where: { deviceId: { in: [board, boardB] } } });
    const people = Object.values(users).map((one) => one.id);
    await db.notification.deleteMany({ where: { userId: { in: people } } });
    await db.device.deleteMany({ where: { deviceId: { in: [board, boardB, boardFull, boardLone, lone, handed] } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: people } }, { subjectId: { in: [...ids, board, boardB, boardFull, boardLone] } }] } });
    await db.user.deleteMany({ where: { id: { in: people } } });
    await app.close();
  });

  it("gives work to many boards at once: what each person reads, which boards take it, which are left out and why", async () => {
    const missing = `sr-smx-${run}`;
    const preview = await as("engineer").post("/api/recording/work").send({ deviceIds: [board, boardB, missing, boardLone], phraseIds, dryRun: true });
    assert.equal(preview.status, 200, preview.text);
    assert.deepEqual(
      (preview.body.boards as { deviceId: string; reason: string | null; replaces: boolean }[]).map((one) => [one.deviceId, one.reason, one.replaces]),
      [
        [board, null, false],
        [boardB, "BOARD_NO_PAGE", false],
        [missing, "DEVICE_NOT_FOUND", false],
        [boardLone, "BOARD_NO_OWNER", false],
      ],
      "a board not linked to an account records nothing",
    );
    assert.deepEqual([preview.body.given, preview.body.replaced, preview.body.skipped], [1, 0, 3]);
    assert.deepEqual([preview.body.phrases, preview.body.wake, preview.body.commands], [2, 1, 1], "the phrases asked for and no others");
    assert.deepEqual(
      [(preview.body.styles as string[]).length, preview.body.takes, preview.body.perPerson],
      [2, 1, preview.body.phrases * 2],
      "every phrase in two styles, one take each",
    );
    assert.equal(plans().length, 0, "a preview gives nothing");
    const strange = await as("engineer").post("/api/recording/work").send({ deviceIds: [board], phraseIds: [...phraseIds, randomUUID()], dryRun: true });
    assert.deepEqual([strange.status, strange.body.fields], [400, ["phraseIds"]], "a phrase nobody has is no work");
    const chosen = await as("engineer").post("/api/recording/work").send({ deviceIds: [board], phraseIds, dryRun: true, styles: ["HIGH_PITCH", "NEAR"], takes: 2 });
    assert.deepEqual(
      [chosen.body.styles, chosen.body.takes, chosen.body.perPerson, chosen.body.perPersonSeconds],
      [["HIGH_PITCH", "NEAR"], 2, chosen.body.phrases * 4, chosen.body.phrases * 40],
      "the styles and takes picked: every phrase × two styles × two takes, ten seconds a take",
    );
    assert.equal((await as("engineer").post("/api/recording/work").send({ deviceIds: [board], phraseIds, dryRun: true, styles: ["SHOUT"] })).status, 400);
    const bare = await as("engineer").post("/api/recording/work").send({ deviceIds: [], phraseIds: [], dryRun: true });
    assert.deepEqual([bare.status, bare.body.styles, bare.body.takes, bare.body.perPerson], [200, preview.body.styles, 1, 0], "the usual styles and takes show before anything is picked");
    const nothing = await as("engineer").post("/api/recording/work").send({ deviceIds: [], phraseIds });
    assert.deepEqual([nothing.status, nothing.body.message, nothing.body.fields], [400, "VALIDATION_FAILED", ["deviceIds"]], "no board, nothing to give");
    const silent = await as("engineer").post("/api/recording/work").send({ deviceIds: [board], phraseIds: [] });
    assert.deepEqual([silent.status, silent.body.fields], [400, ["phraseIds"]], "no phrase, nothing to give");
    const recording = await as("engineer").get(`/api/devices?recording=true&search=${run}`);
    assert.equal(recording.status, 200, recording.text);
    assert.deepEqual(
      (recording.body.rows as { deviceId: string }[]).map((one) => one.deviceId).sort(),
      [board, boardFull, boardLone].sort(),
      "only boards whose page records",
    );
    assert.equal((await as("owner").post("/api/recording/work").send({ deviceIds: [board], phraseIds })).status, 403, "an owner gives no work");

    const given = await as("engineer").post("/api/recording/work").send({ deviceIds: [board, boardB, boardFull, boardLone], phraseIds });
    assert.equal(given.status, 200, given.text);
    assert.equal(given.body.given, 2);
    const plan = plans().at(-1);
    assert.ok(plan);
    assert.deepEqual(plan.work, { phrases: given.body.phrases, styles: 2, takes: 1 }, "the page shows the work before anyone is added");
    assert.deepEqual([plan.people, plan.items], [[], []]);
    for (const left of [boardB, boardLone]) {
      assert.equal(sent.filter((one) => one.topic === "sample_plan" && one.deviceId === left).length, 0, "a board that cannot record gets nothing");
    }
    assert.equal(await db.notification.count({ where: { userId: users.owner.id, kind: "SAMPLE_REQUEST", deviceId: board } }), 1, "the owner hears of it");
    const open = await as("engineer").get(`/api/recording/work?open=true&deviceId=${board}`);
    assert.equal(open.status, 200, open.text);
    assert.deepEqual(
      (open.body.rows as { device: { deviceId: string }; people: number; phrases: number }[]).map((one) => [one.device.deviceId, one.people, one.phrases]),
      [[board, 0, 2]],
    );
    const both = await as("engineer").get(`/api/recording/work?open=true&deviceIds=${board},${boardFull},${boardB}`);
    assert.equal(both.status, 200, both.text);
    assert.deepEqual((both.body.rows as { device: { deviceId: string } }[]).map((one) => one.device.deviceId).sort(), [board, boardFull].sort());
  });

  it("keeps the people an owner adds in the board's Settings: a new name is a new speaker, the same one again the same person", async () => {
    const lan = await add(board, { name: `  Lan   ${run} `, gender: "FEMALE", region: "NAM", birthYear: 1990 });
    assert.deepEqual([lan.op, lan.state], ["ADD", "ADDED"]);
    assert.ok(lan.code);
    const made = await db.speaker.findUniqueOrThrow({ where: { code: lan.code }, include: { consents: true } });
    assert.deepEqual([made.name, made.gender, made.region, made.birthYear, made.createdById], [`Lan ${run}`, "FEMALE", "NAM", 1990, null]);
    assert.deepEqual(
      made.consents.map((one) => [one.scope, [...one.purposes].sort(), one.recordedById, one.expiresOn]),
      [["BOARD_PAGE", ["EVALUATION", "SPEAKER_ID", "TRAINING"], users.owner.id, null]],
      "the consent ticked on the page, for learning, testing and telling voices apart, recorded by the owner, with no end",
    );
    const plan = plans().at(-1);
    assert.ok(plan);
    assert.deepEqual(
      plan.people,
      [{ code: lan.code, name: `Lan ${run}`, gender: "FEMALE", region: "NAM", birthYear: 1990, voiceprint: false }],
      "the page picks a person, never asks again",
    );
    const styles = plan.items.map((one) => one.style);
    const order = ["NORMAL", "FAR"];
    assert.ok(styles.includes("NORMAL") && styles.includes("FAR"));
    assert.deepEqual(
      styles,
      [...styles].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
      "every phrase in one style before the next, so a person moves only when the style changes",
    );
    assert.equal(plan.seconds, 8);

    const again = await add(board, { name: `lan ${run}`, gender: "FEMALE", region: "NAM" });
    assert.deepEqual(again, { op: "ADD", state: "ADDED", code: lan.code }, "case and spaces aside, the same person");
    const other = await add(board, { name: `Lan ${run}`, gender: "FEMALE", region: "BAC" });
    assert.equal(other.state, "ADDED");
    assert.notEqual(other.code, lan.code, "another region is somebody else");
    const minh = await add(board, { name: `Minh ${run}`, gender: "MALE", region: "BAC" });
    assert.equal(minh.state, "ADDED");
    assert.deepEqual(plans().at(-1)?.people.map((one) => one.code), [lan.code, other.code, minh.code]);

    assert.deepEqual(await add(board, { name: `Hoa ${run}`, consent: false }), { op: "ADD", state: "REFUSED" }, "no consent, nobody added");
    assert.deepEqual(await add(board, { name: "   " }), { op: "ADD", state: "REFUSED" });
    assert.deepEqual(await add(board, { name: `Hoa ${run}`, birthYear: 2099 }), { op: "ADD", state: "REFUSED" });
    assert.deepEqual(await add(boardLone, { name: `Hoa ${run}` }), { op: "ADD", state: "NO_OWNER" }, "a board not linked to an account has no people");
    const before = answers(board).length;
    await up(board, "recorder", { op: "ADD", name: `Hoa ${run}`, gender: "FEMALE", region: "NAM", consent: true }, true);
    assert.equal(answers(board).length, before, "a kept copy is an old ask, not answered");

    const edited = await person(board, { op: "EDIT", code: minh.code, name: `Minh Quân ${run}`, gender: "MALE", region: "BAC", birthYear: 1985 });
    assert.deepEqual(edited, { op: "EDIT", state: "EDITED", code: minh.code });
    const renamed = await db.speaker.findUniqueOrThrow({ where: { code: minh.code } });
    assert.deepEqual([renamed.name, renamed.birthYear], [`Minh Quân ${run}`, 1985]);
    assert.equal(plans().at(-1)?.people.find((one) => one.code === minh.code)?.name, `Minh Quân ${run}`, "the page shows the edit");
    assert.deepEqual(await person(board, { op: "EDIT", code: minh.code, name: " ", gender: "MALE", region: "BAC" }), { op: "EDIT", state: "REFUSED" });
    assert.deepEqual(await person(board, { op: "EDIT", code: "spk_99999", name: "Ai", gender: "MALE", region: "BAC" }), { op: "EDIT", state: "NOT_FOUND" });
    assert.deepEqual(await person(board, { op: "REMOVE", code: "spk_99999" }), { op: "REMOVE", state: "NOT_FOUND" });

    const roster = rosters(board).at(-1);
    assert.deepEqual(
      [roster?.check, roster?.speakers],
      [
        false,
        [
          { id: lan.code, name: `Lan ${run}` },
          { id: other.code, name: `Lan ${run}` },
          { id: minh.code, name: `Minh Quân ${run}` },
        ],
      ],
      "the board's people are its voice check list too",
    );

    const twice = await add(boardFull, { name: `Lan ${run}`, gender: "FEMALE", region: "NAM" });
    assert.deepEqual(twice, { op: "ADD", state: "ADDED", code: lan.code }, "the same owner's person on a second board keeps one code");
    for (let at = 0; at < 7; at++) {
      assert.equal((await add(boardFull, { name: `Người ${at} ${run}` })).state, "ADDED");
    }
    assert.deepEqual(await add(boardFull, { name: `Người 9 ${run}` }), { op: "ADD", state: "FULL" }, "eight people a board, as sample_plan holds");
    const elsewhere = await person(boardFull, { op: "EDIT", code: minh.code, name: "Minh", gender: "MALE", region: "BAC" });
    assert.deepEqual(elsewhere, { op: "EDIT", state: "NOT_FOUND" }, "another board's person");
    const men = await as("engineer").get(`/api/speakers?gender=MALE&search=${run}`);
    assert.equal(men.status, 200, men.text);
    assert.deepEqual((men.body.rows as { code: string }[]).map((one) => one.code), [minh.code], "the registry filters by voice");
    const counted = await as("engineer").get("/api/speakers/counts");
    assert.equal(counted.status, 200, counted.text);
    assert.ok(counted.body.gender.MALE >= 1 && counted.body.gender.FEMALE >= 9 && counted.body.region.BAC >= 2, "people counted by voice and region");
  });

  it("keeps a sample the board's page recorded for a slot, judges it down to the page, and opens the slot again", async () => {
    const before = plans().at(-1);
    assert.ok(before);
    const first = before.items[0];
    const file = wav(1.2);
    const name = await record(first.takeId, file);
    const sample = await db.sample.findFirstOrThrow({ where: { deviceId: board } });
    assert.deepEqual([sample.source, sample.durationMs], ["BOARD", 1200]);
    assert.equal((await db.speaker.findUniqueOrThrow({ where: { id: sample.speakerId } })).code, before.people[first.person]?.code);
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
    const ofBoard = await as("engineer").get(`/api/samples?deviceId=${board}`);
    assert.deepEqual([ofBoard.status, ofBoard.body.total], [200, 1], "samples filter by the board that recorded them");
    assert.equal((await as("engineer").get(`/api/samples?deviceId=${boardB}`)).body.total, 0);
    const strayed = await record("console", wav(0.5));
    assert.deepEqual(acks().at(-1), { boot: BOOT, captureSeq: strayed }, "what no slot waits for is acked all the same");
    assert.equal(await db.sample.count({ where: { deviceId: board } }), 1);
  });

  it("takes a person off a board's work once their consent is revoked, and back once they tick it again", async () => {
    const minh = plans().at(-1)?.people.find((one) => one.name.startsWith("Minh"));
    assert.ok(minh);
    const speaker = await db.speaker.findUniqueOrThrow({ where: { code: minh.code } });
    const consent = await db.consent.findFirstOrThrow({ where: { speakerId: speaker.id } });
    const revoked = await as("engineer").post(`/api/speakers/${speaker.id}/consents/${consent.id}/revoke`);
    assert.equal(revoked.status, 200, revoked.text);
    assert.ok(!plans().at(-1)?.people.some((one) => one.code === minh.code), "off the page's work");
    assert.ok(!rosters(board).at(-1)?.speakers.some((one) => one.id === minh.code), "and off the voice check list, so the board drops the voiceprint");
    assert.deepEqual(await add(board, { name: minh.name, gender: "MALE", region: "BAC" }), { op: "ADD", state: "ADDED", code: minh.code });
    assert.ok(plans().at(-1)?.people.some((one) => one.code === minh.code), "ticked again, back on it");
    assert.ok(rosters(board).at(-1)?.speakers.some((one) => one.id === minh.code), "and back on the voice check list");
    assert.equal(await db.consent.count({ where: { speakerId: speaker.id, revokedAt: null } }), 1, "a new consent, the revoked one stays revoked");
  });

  it("gives the board's settings a password once the board is online, and a new one only once the board keeps it", async () => {
    await up(board, "status", { deviceId: board, state: "ONLINE", fw: "0.2.0", chip: "esp32s3", board: "C", ip: "192.168.1.23" });
    const device = await db.device.findUniqueOrThrow({ where: { deviceId: board } });
    assert.equal(device.ip, "192.168.1.23");
    assert.match(device.webPin ?? "", /^\d{6}$/);
    assert.deepEqual(orders(board).at(-1), { op: "SET_CONFIG", key: "web/pin", value: Number(device.webPin) });
    assert.equal(device.webPinSent, true);

    const renewed = await renew(board, { kind: "CONFIG", code: "WEB_PIN" });
    assert.equal(renewed.status, 200, renewed.text);
    assert.match(renewed.body.pin as string, /^\d{6}$/);
    assert.equal(renewed.body.sent, true);
    assert.deepEqual(orders(board).at(-1), { op: "SET_CONFIG", key: "web/pin", value: Number(renewed.body.pin) });
    assert.equal((await as("other").post(`/api/devices/${board}/web-pin`)).status, 404, "another person's board answers as missing");
    const shown = await as("owner").get(`/api/devices/${board}`);
    assert.equal(shown.body.webPin, renewed.body.pin);
    const kept = Number(renewed.body.pin);

    const silent = await renew(board);
    assert.deepEqual([silent.status, silent.body.message], [409, "BOARD_NO_ANSWER"], "no CONFIG from the board: no new PIN (negative control)");
    assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId: board } })).webPin, renewed.body.pin, "the web keeps the old PIN");
    assert.deepEqual(orders(board).at(-1), { op: "SET_CONFIG", key: "web/pin", value: kept }, "and sends it again, in case the board wrote late");
    const refused = await renew(board, { kind: "ERROR", code: "CONFIG_REFUSED" });
    assert.deepEqual([refused.status, refused.body.message], [409, "CONFIG_REFUSED"]);
    assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId: board } })).webPin, renewed.body.pin);

    const sent = orders(board).length;
    await up(board, "status", { deviceId: board, state: "OFFLINE" });
    const offline = await as("owner").post(`/api/devices/${board}/web-pin`);
    assert.deepEqual([offline.status, offline.body.message], [409, "DEVICE_OFFLINE"], "an offline board keeps its PIN");
    await up(board, "status", { deviceId: board, state: "ONLINE", fw: "recovery-0.1.0", chip: "esp32s3", board: "C", ip: "192.168.1.23" });
    assert.equal(orders(board).length, sent, "the recovery app takes no down/cmd, so it is sent no PIN");
    const recovering = await as("owner").post(`/api/devices/${board}/web-pin`);
    assert.deepEqual([recovering.status, recovering.body.message], [409, "DEVICE_OFFLINE"], "nor a new one while it is there");
    await up(board, "status", { deviceId: board, state: "ONLINE", fw: "0.2.1", chip: "esp32s3", board: "C", ip: "192.168.1.23" });
    const pins = orders(board).slice(sent).filter((one) => one.op === "SET_CONFIG");
    assert.deepEqual(pins, [{ op: "SET_CONFIG", key: "web/pin", value: kept }], "a board back on its firmware gets its PIN once more");
  });

  it("keeps a board with no owner without a password, gives each new owner a new one, and takes it back with the owner", async () => {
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

  it("keeps a board's recorders: new work replaces the last and reaches them, taking one off ends their part, closed work leaves them listed", async () => {
    type Listed = { work: { id: string; people: number } | null; people: { speaker: { code: string; gender: string | null }; sessionId: string | null; nextStyle: string | null; consent: string }[] };
    const listed = async (who: Who) => as(who).get(`/api/devices/${board}/recorders`);
    const before = await listed("engineer");
    assert.equal(before.status, 200, before.text);
    const held = before.body as Listed;
    assert.ok(held.work && held.work.people >= 3);
    assert.ok(held.people.some((one) => one.speaker.code === speakers[0]?.code && one.speaker.gender === "FEMALE"), "the people added are on the list");
    const first = held.people.find((one) => one.speaker.code === speakers[0]?.code);
    assert.ok(first?.sessionId && ["NORMAL", "FAR"].includes(first.nextStyle ?? ""), "the card says which style a person is at");
    assert.equal((await listed("owner")).status, 200, "the owner reads the list");
    assert.equal((await listed("other")).status, 404);
    const detail = await as("engineer").get(`/api/recording/work/${held.work.id}`);
    assert.equal(detail.status, 200, detail.text);
    assert.equal((detail.body.recorders as unknown[]).length, held.work.people);
    assert.deepEqual(detail.body.verdicts, { accepted: 0, rejected: 1, review: 0, checking: 0 }, "the sample turned down counts as one to record again");

    const preview = await as("engineer").post("/api/recording/work").send({ deviceIds: [board], dryRun: true, phraseIds: [wakeId] });
    assert.deepEqual((preview.body.boards as { replaces: boolean; people: number }[]).map((one) => one.replaces), [true], "the board's open work will be replaced");
    const ready = (preview.body.boards as { people: number }[])[0]?.people ?? 0;
    const replaced = await as("engineer").post("/api/recording/work").send({ deviceIds: [board], phraseIds: [wakeId] });
    assert.equal(replaced.status, 200, replaced.text);
    assert.equal((await db.boardWork.findUniqueOrThrow({ where: { id: held.work.id } })).closedAt !== null, true, "the last work closed");
    const now = (await listed("engineer")).body as Listed;
    assert.ok(now.work && now.work.id !== held.work.id);
    assert.equal(now.work.people, ready, "everyone on the board with a valid consent has a part of the new work");
    const wakeWork = await db.boardWork.findFirstOrThrow({ where: { deviceId: board, closedAt: null } });
    assert.deepEqual(wakeWork.phraseIds, [wakeId], "the one phrase asked for");
    assert.deepEqual(plans().at(-1)?.work, { phrases: wakeWork.phraseIds.length, styles: 2, takes: 1 });

    const back = await db.speaker.findUniqueOrThrow({ where: { id: speakers[0]?.id } });
    assert.ok(back.name && back.gender && back.region);
    const off = await as("engineer").delete(`/api/devices/${board}/recorders/${back.id}`);
    assert.equal(off.status, 204, off.text);
    assert.equal(await db.recordingSession.count({ where: { deviceId: board, speakerId: back.id, closedAt: null } }), 0, "their part there ended");
    assert.equal((await as("engineer").delete(`/api/devices/${board}/recorders/${back.id}`)).status, 404);
    assert.deepEqual(await add(board, { name: back.name, gender: back.gender, region: back.region }), { op: "ADD", state: "ADDED", code: back.code });
    assert.equal(
      await db.recordingSession.count({ where: { workId: now.work.id, speakerId: back.id, closedAt: null } }),
      1,
      "added again, they go on with the part their removal closed",
    );

    const part = await db.recordingSession.findFirstOrThrow({ where: { workId: now.work.id, closedAt: null, speakerId: { not: back.id } } });
    await db.recordingSession.update({ where: { id: part.id }, data: { closedAt: new Date() } });
    const done = await db.speaker.findUniqueOrThrow({ where: { id: part.speakerId } });
    assert.ok(done.name && done.gender && done.region);
    assert.deepEqual(await add(board, { name: done.name, gender: done.gender, region: done.region }), { op: "ADD", state: "ADDED", code: done.code });
    assert.notEqual((await db.recordingSession.findUniqueOrThrow({ where: { id: part.id } })).closedAt, null, "a part closed while on the board stays closed");

    const removed = await person(board, { op: "REMOVE", code: done.code });
    assert.deepEqual(removed, { op: "REMOVE", state: "REMOVED", code: done.code });
    assert.equal(await db.deviceRecorder.count({ where: { deviceId: board, speakerId: done.id, removedAt: null } }), 0);
    assert.equal(await db.deviceRecorder.count({ where: { deviceId: board, speakerId: done.id, removedAt: { not: null } } }), 1, "kept as having left the board");
    assert.ok(!plans().at(-1)?.people.some((one) => one.code === done.code), "off the page's people");
    assert.ok(!rosters(board).at(-1)?.speakers.some((one) => one.id === done.code), "and off its voice check list");
    assert.equal(await db.consent.count({ where: { speakerId: done.id, revokedAt: null } }) > 0, true, "their consent and samples stay");
    assert.deepEqual(await person(board, { op: "REMOVE", code: done.code }), { op: "REMOVE", state: "NOT_FOUND" });
    const left = ((await listed("engineer")).body as Listed & { left: { speaker: { code: string } }[] }).left;
    assert.ok(left.some((one) => one.speaker.code === done.code), "the board's card shows them as having left");
    const returned = await add(board, { name: done.name, gender: done.gender, region: done.region });
    assert.equal(returned.state, "ADDED");
    assert.notEqual(returned.code, done.code, "added again after leaving, a new person who enrols from the start");
    assert.equal((await db.speaker.findUniqueOrThrow({ where: { code: returned.code } })).formerId, done.id, "linked to who they were");

    const closed = await as("engineer").post(`/api/recording/work/${now.work.id}/close`);
    assert.equal(closed.status, 200, closed.text);
    assert.equal((await as("engineer").post(`/api/recording/work/${now.work.id}/close`)).status, 409);
    const empty = plans().at(-1);
    assert.equal(empty?.work, undefined, "no work");
    assert.ok(empty && empty.people.length > 0 && empty.items.length === 0, "the board's people stay on the page without work");
    const hoa = await add(board, { name: `Hoa ${run}` });
    assert.equal(hoa.state, "ADDED", "people are added with or without work");
    assert.equal(await db.recordingSession.count({ where: { deviceId: board, speaker: { code: hoa.code }, closedAt: null } }), 0, "no work, no part");

    assert.equal((await as("engineer").post("/api/recording/work").send({ deviceIds: [board], phraseIds })).status, 200);
    assert.equal((await as("engineer").patch(`/api/devices/${board}`).send({ ownerId: users.other.id })).status, 200);
    const cleared = (await listed("engineer")).body as Listed;
    assert.deepEqual([cleared.work, cleared.people], [null, []], "the hand-over closed the work and cleared the list");
    assert.equal(await db.recordingSession.count({ where: { deviceId: board, source: "BOARD", closedAt: null } }), 0);
  });

  it("ties each look-alike to one wake word, refusing one without it, one tied to a command, and the removal of a word that has some", async () => {
    const bare = await as("engineer").post("/api/phrases").send({ text: `gừng ơi ${run}`, kind: "WAKE_NEAR" });
    assert.deepEqual([bare.status, bare.body.message], [400, "PHRASE_WAKE_REQUIRED"]);
    const onCommand = await as("engineer").post("/api/phrases").send({ text: `gừng ơi ${run}`, kind: "WAKE_NEAR", wakeId: phraseIds[1] });
    assert.deepEqual([onCommand.status, onCommand.body.message], [400, "PHRASE_WAKE_INVALID"]);
    const commandWithWake = await as("engineer").post("/api/phrases").send({ text: `tắt đèn ${run}`, kind: "COMMAND", wakeId });
    assert.equal(commandWithWake.status, 400, "a command belongs to no wake word");
    const near = await as("engineer").post("/api/phrases").send({ text: `gừng ơi ${run}`, kind: "WAKE_NEAR", wakeId });
    assert.equal(near.status, 200, near.text);
    assert.deepEqual(near.body.wake, { id: wakeId, text: `trợ lý ${run}` });
    const wake = (await as("engineer").get(`/api/phrases?kind=WAKE&search=${run}`)).body.rows as { id: string; near: number }[];
    assert.deepEqual(wake.map((one) => [one.id, one.near]), [[wakeId, 1]], "a wake word counts its look-alikes");
    const listed = (await as("engineer").get(`/api/phrases?wakeId=${wakeId}`)).body.rows as { id: string }[];
    assert.deepEqual(listed.map((one) => one.id), [near.body.id]);
    assert.equal((await as("engineer").delete(`/api/phrases/${near.body.id as string}`)).status, 204);

    const fresh = await as("engineer").post("/api/phrases").send({ text: `gọi board ${run}`, kind: "WAKE" });
    const freshNear = await as("engineer").post("/api/phrases").send({ text: `gọi bò ${run}`, kind: "WAKE_NEAR", wakeId: fresh.body.id });
    assert.equal(freshNear.status, 200, freshNear.text);
    const gone = await as("engineer").delete(`/api/phrases/${fresh.body.id as string}`);
    assert.deepEqual([gone.status, gone.body.message], [409, "PHRASE_HAS_NEAR"], "a wake word with no sample but a look-alike stays");
    assert.equal((await as("engineer").delete(`/api/phrases/${freshNear.body.id as string}`)).status, 204);
    assert.equal((await as("engineer").delete(`/api/phrases/${fresh.body.id as string}`)).status, 204);
  });

  it("gives each wake word's own look-alikes with it, each read once with the styles taking turns, and leaves them out of command work", async () => {
    const texts = [`mừng ơi ${run}`, `vừng ${run}`, `ơi ${run}`].sort();
    const made = await as("engineer").post("/api/phrases/many").send({ kind: "WAKE_NEAR", wakeId: phraseIds[0], texts });
    assert.equal(made.status, 200, made.text);
    const near = await db.phrase.findMany({ where: { kind: "WAKE_NEAR", text: { in: texts } }, orderBy: { text: "asc" } });
    phraseIds.push(...near.map((one) => one.id));
    assert.deepEqual(near.map((one) => one.text), texts);

    const other = await as("engineer").post("/api/phrases").send({ text: `chào board ${run}`, kind: "WAKE" });
    assert.equal(other.status, 200, other.text);
    phraseIds.push(other.body.id as string);
    const alone = await as("engineer").post("/api/recording/work").send({ deviceIds: [boardFull], dryRun: true, phraseIds: [other.body.id] });
    assert.deepEqual([alone.body.wake, alone.body.near], [1, 0], "a new word alone brings none of the other word's look-alikes");
    const offered = (await as("engineer").get("/api/phrases/choices")).body.wakes as { id: string; near: number }[];
    assert.deepEqual(
      [wakeId, other.body.id as string].map((id) => offered.find((one) => one.id === id)?.near),
      [3, 0],
      "the choices say which word has none",
    );

    const both = [wakeId, commandId];
    const preview = await as("engineer").post("/api/recording/work").send({ deviceIds: [boardFull], dryRun: true, phraseIds: both });
    assert.equal(preview.status, 200, preview.text);
    assert.deepEqual([preview.body.near, preview.body.perPerson], [3, 2 * 2 + 3], "every phrase in two styles, then each look-alike of its word once");
    const named = await as("engineer").post("/api/recording/work").send({ deviceIds: [boardFull], dryRun: true, phraseIds: [near[0]?.id] });
    assert.equal(named.status, 400, "a look-alike goes with its word, never by itself");
    const commands = await as("engineer").post("/api/recording/work").send({ deviceIds: [boardFull], dryRun: true, phraseIds: [commandId] });
    assert.deepEqual([commands.body.near, commands.body.perPerson], [0, 2], "no wake word, no look-alikes");

    const given = await as("engineer").post("/api/recording/work").send({ deviceIds: [boardFull], phraseIds: both });
    assert.equal(given.status, 200, given.text);
    const plan = sent.filter((one) => one.topic === "sample_plan" && one.deviceId === boardFull).at(-1)?.payload as SamplePlanPayload | undefined;
    assert.deepEqual(plan?.work, { phrases: preview.body.phrases, styles: 2, takes: 1, near: 3 }, "the board's page counts the look-alikes");
    const work = await db.boardWork.findFirstOrThrow({ where: { deviceId: boardFull, closedAt: null } });
    const part = await db.recordingSession.findFirstOrThrow({ where: { workId: work.id }, orderBy: { openedAt: "asc" } });
    const session = await as("engineer").get(`/api/recording/sessions/${part.id}`);
    assert.equal(session.status, 200, session.text);
    const slots = session.body.slots as { phraseId: string; style: string; take: number }[];
    assert.deepEqual(
      slots.filter((one) => near.some((held) => held.id === one.phraseId)).map((one) => [one.phraseId, one.style, one.take]),
      [
        [near[0]?.id, "NORMAL", 1],
        [near[2]?.id, "NORMAL", 1],
        [near[1]?.id, "FAR", 1],
      ],
      "the k-th look-alike in the k-th style round the styles, after the phrases of that style",
    );
    const phrases = preview.body.phrases as number;
    assert.deepEqual(
      slots.map((one) => one.style),
      [...Array<string>(phrases + 2).fill("NORMAL"), ...Array<string>(phrases + 1).fill("FAR")],
      "a person still moves only when the style changes",
    );
    assert.equal(session.body.total, preview.body.perPerson);
    const open = await as("engineer").get(`/api/recording/work?open=true&deviceId=${boardFull}`);
    assert.deepEqual(
      (open.body.rows as { near: number; people: number; total: number }[]).map((one) => [one.near, one.total]),
      [[3, open.body.rows[0].people * preview.body.perPerson]],
    );
    const lone = await as("engineer").post("/api/recording/sessions").send({ speakerId: part.speakerId, phraseIds: [near[1]?.id] });
    assert.equal(lone.status, 200, lone.text);
    assert.deepEqual(
      [lone.body.total, (lone.body.slots as { style: string; take: number }[]).map((one) => [one.style, one.take])],
      [1, [["NORMAL", 1]]],
      "a look-alike asked for by name is read once too",
    );
    await db.recordingSession.update({ where: { id: lone.body.id as string }, data: { closedAt: new Date() } });
  });

  it("puts a person whose code has passed spk_9999 on the board's voice check list, as a slot holds up to five digits", async () => {
    await db.$executeRaw`SELECT setval('"Speaker_code_seq"', GREATEST(12344, (SELECT last_value FROM "Speaker_code_seq")))`;
    const far = await add(board, { name: `Xa ${run}` });
    assert.equal(far.state, "ADDED");
    assert.match(far.code ?? "", /^spk_[0-9]{5}$/);
    assert.ok(rosters(board).at(-1)?.speakers.some((one) => one.id === far.code), "a five-digit code is in the list the board gets");
  });
});
