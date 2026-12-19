import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Readable } from "node:stream";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import type { EnrolTextPayload } from "../src/common/generated/enrol_text.js";
import type { RecorderAnswerPayload } from "../src/common/generated/recorder_answer.js";
import type { RecorderAskPayload } from "../src/common/generated/recorder_ask.js";
import type { SamplePlanPayload } from "../src/common/generated/sample_plan.js";
import { bytesVector, SpeakerClient } from "../src/common/speaker.client.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { CapturesModule } from "../src/modules/captures/captures.module.js";
import { NoteSpeakersService } from "../src/modules/captures/note-speakers.service.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";
import { RecordingModule } from "../src/modules/recording/recording.module.js";
import { SamplesService } from "../src/modules/samples/samples.service.js";
import { SpeakersModule } from "../src/modules/speakers/speakers.module.js";
import { VoiceprintsService } from "../src/modules/speakers/voiceprints.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const DIMS = 192;
const MODEL = "test_extractor@00000000";

// A voice as the fake speaker service hears it: a unit vector along one axis, a little of a second one mixed in.
function voice(axis: number, near = -1, share = 0): Float32Array {
  const vector = new Float32Array(DIMS);
  vector[axis] = 1;
  if (near >= 0) {
    vector[near] = share;
  }
  const norm = Math.hypot(...vector);
  return vector.map((value) => value / norm);
}

// A WAV whose first data byte names the voice the fake service gives it.
function wavOf(axis: number): Buffer {
  const file = Buffer.alloc(44 + 3200);
  file.write("RIFF", 0, "ascii");
  file.writeUInt32LE(36 + 3200, 4);
  file.write("WAVEfmt ", 8, "ascii");
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(16000, 24);
  file.writeUInt32LE(32000, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36, "ascii");
  file.writeUInt32LE(3200, 40);
  file[44] = axis;
  return file;
}

describe("voice enrolment on the board's page, and who spoke each note (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const board = `sr-enr-${run}`;
  const plain = `sr-enp-${run}`;
  const other = `sr-eno-${run}`;
  const users = {} as Record<"engineer" | "owner" | "stranger", { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: unknown }[] = [];
  const objects = new Map<string, Buffer>();
  const speakers: string[] = [];
  const captures: string[] = [];
  let setId = "";
  let passagesBefore: string[] = [];
  // The voice the fake speaker service hears in a WAV, by its first data byte.
  const heard = new Map<number, Float32Array>();

  const as = (who: keyof typeof users) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    put: (path: string) => request(app.getHttpServer()).put(path).set("Authorization", `Bearer ${users[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const up = (deviceId: string, topic: "recorder" | "status", body: object) =>
    mqtt.ingest(`sr/${deviceId}/up/${topic}`, Buffer.from(JSON.stringify(body)), false, new Date());
  const answers = (deviceId: string) =>
    sent.filter((one) => one.topic === "recorder_answer" && one.deviceId === deviceId).map((one) => one.payload as RecorderAnswerPayload);
  const plans = (deviceId: string) => sent.filter((one) => one.topic === "sample_plan" && one.deviceId === deviceId).map((one) => one.payload as SamplePlanPayload);
  const ask = async (deviceId: string, body: RecorderAskPayload) => {
    await up(deviceId, "recorder", body);
    const answer = answers(deviceId).at(-1);
    assert.ok(answer, `an answer to ${body.op}`);
    if (answer.code && body.op === "ADD") {
      speakers.push((await db.speaker.findUniqueOrThrow({ where: { code: answer.code } })).id);
    }
    return answer;
  };
  const add = (deviceId: string, name: string) => ask(deviceId, { op: "ADD", name: `${name} ${run}`, gender: "FEMALE", region: "BAC", consent: true });
  const stubStore = (minio: MinioService) => {
    minio.store = async (bucket, key, bytes) => {
      objects.set(`${bucket}/${key}`, Buffer.from(bytes));
    };
    minio.read = async (bucket, key) => {
      const held = objects.get(`${bucket}/${key}`);
      return held ? Readable.from([held]) : null;
    };
  };
  // A sample of one slot of an enrolment, kept as the board's take of it would be, then judged.
  const sampleOf = async (sessionId: string, phraseId: string, take: number, axis: number, status: "ACCEPTED" | "REJECTED" = "ACCEPTED") => {
    const session = await db.recordingSession.findUniqueOrThrow({ where: { id: sessionId }, include: { speaker: true } });
    const id = randomUUID();
    const objectKey = `${session.speaker.code}/${sessionId}/${id}.wav`;
    objects.set(`samples/${objectKey}`, wavOf(axis));
    await db.sample.create({
      data: {
        id,
        source: "BOARD",
        sessionId,
        deviceId: session.deviceId,
        speakerId: session.speakerId,
        phraseId,
        style: "NORMAL",
        take,
        objectKey,
        sha256: id,
        sizeBytes: 3244,
        durationMs: 20000,
        rateHz: 16000,
        channels: 1,
        status,
      },
    });
  };
  // A journal note of a board whose voice the fake service hears along axis.
  const noteOf = async (deviceId: string, axis: number) => {
    const id = randomUUID();
    const noteKey = `${deviceId}/${id}.wav`;
    objects.set(`captures/${noteKey}`, wavOf(axis));
    const now = new Date();
    await db.capture.create({
      data: {
        id,
        deviceId,
        boot: 1,
        captureSeq: captures.length + 1,
        uptimeMs: 1000 + captures.length,
        mode: "JOURNAL",
        takenAt: now,
        clock: "BOARD",
        listedAt: now,
        late: false,
        imageBytes: 0,
        noteBytes: 3244,
        noteMs: 20000,
        noteDropped: 0,
        noteKey,
        receivedAt: now,
        ownerId: users.owner.id,
      },
    });
    captures.push(id);
    await app.get(NoteSpeakersService).hear(id, wavOf(axis));
    return id;
  };
  const namedOn = async (captureId: string) =>
    (await db.noteSpeaker.findUniqueOrThrow({ where: { captureId_model: { captureId, model: MODEL } }, include: { speaker: true } })).speaker?.code ?? null;

  before(async () => {
    process.env.QUEUE_PREFIX = `t77${run}`;
    process.env.SAMPLE_MAX_SECONDS = "8";
    process.env.SPEAKER_URL = "http://speaker.test:8000";
    process.env.NOTE_SPEAKER_MIN_SCORE = "0.6";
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
    // The suite never reaches MinIO or a speaker service: files sit in memory, and a WAV's first data byte is its voice.
    stubStore(app.select(CapturesModule).get(MinioService, { strict: true }));
    stubStore(app.select(RecordingModule).get(MinioService, { strict: true }));
    stubStore(app.select(SpeakersModule).get(MinioService, { strict: true }));
    for (const client of [app.select(SpeakersModule).get(SpeakerClient, { strict: true })]) {
      client.embed = async (wav: Buffer) => ({ model: MODEL, vector: heard.get(wav[44]) ?? voice(wav[44]) });
      client.model = async () => MODEL;
    }
    app.get(SamplesService).ask = async () => undefined;
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [
      ["engineer", "ENGINEER"],
      ["owner", "USER"],
      ["stranger", "USER"],
    ] as const) {
      const email = `${who}-enr-${run}@test.local`;
      const phone = role === "USER" ? `09${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
    const set = await db.commandSet.create({
      data: {
        name: `enrol ${run}`,
        items: {
          create: [
            { position: 0, commandId: `den_${run}`, text: `bật đèn ${run}` },
            { position: 1, commandId: `quat_${run}`, text: `bật quạt ${run}` },
            { position: 2, commandId: `rem_${run}`, text: `kéo rèm ${run}` },
          ],
        },
      },
    });
    setId = set.id;
    await db.phrase.createMany({
      data: [`bật đèn ${run}`, `bật quạt ${run}`, `kéo rèm ${run}`].map((text, at) => ({ text, kind: "COMMAND" as const, commandId: `c${at}_${run}` })),
    });
    await db.device.createMany({
      data: [
        { deviceId: board, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.owner.id, commandSetId: setId },
        { deviceId: plain, status: "ACTIVE", online: true, chip: "esp32s31", board: "D", features: ["board_page"], ownerId: users.owner.id, commandSetId: setId },
        { deviceId: other, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.stranger.id, commandSetId: setId },
      ],
    });
    passagesBefore = ((await as("engineer").get("/api/phrases/passages")).body.rows as { text: string }[]).map((one) => one.text);
  });

  after(async () => {
    if (passagesBefore.length > 0) {
      await as("engineer").put("/api/phrases/passages").send({ texts: passagesBefore });
    }
    await db.noteSpeaker.deleteMany({ where: { captureId: { in: captures } } });
    await db.capture.deleteMany({ where: { id: { in: captures } } });
    await db.voiceprint.deleteMany({ where: { speakerId: { in: speakers } } });
    await db.boardTake.deleteMany({ where: { deviceId: { in: [board, plain, other] } } });
    await db.sample.deleteMany({ where: { speakerId: { in: speakers } } });
    await db.recordingSession.deleteMany({ where: { speakerId: { in: speakers } } });
    await db.consent.deleteMany({ where: { speakerId: { in: speakers } } });
    await db.speaker.updateMany({ where: { id: { in: speakers } }, data: { formerId: null } });
    await db.speaker.deleteMany({ where: { id: { in: speakers } } });
    await db.phrase.deleteMany({ where: { text: { contains: run } } });
    await db.deviceSnapshot.deleteMany({ where: { deviceId: { in: [board, plain, other] } } });
    await db.device.deleteMany({ where: { deviceId: { in: [board, plain, other] } } });
    await db.commandSet.deleteMany({ where: { id: setId } });
    const people = Object.values(users).map((one) => one.id);
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: people } }, { subjectId: { in: [...speakers, board, plain, other] } }] } });
    await db.user.deleteMany({ where: { id: { in: people } } });
    await app.close();
  });

  it("keeps the passages on the server, edits them together, and sends them to every board and to one that comes online", async () => {
    const held = await as("engineer").get("/api/phrases/passages");
    assert.equal(held.status, 200, held.text);
    assert.ok((held.body.rows as unknown[]).length > 0, "made once from contracts/enrol/vi.json");
    assert.equal((await as("owner").get("/api/phrases/passages")).status, 403, "staff only");

    const texts = [`Đoạn một của ${run}.`, `Đoạn hai của ${run}.`, `Đoạn ba của ${run}.`];
    const before = sent.length;
    const changed = await as("engineer").put("/api/phrases/passages").send({ texts });
    assert.equal(changed.status, 200, changed.text);
    assert.deepEqual((changed.body.rows as { text: string }[]).map((one) => one.text), texts);
    const down = sent.slice(before).filter((one) => one.topic === "enrol");
    assert.ok(down.some((one) => one.deviceId === board) && down.some((one) => one.deviceId === other), "every board gets them");
    assert.deepEqual((down.at(-1)?.payload as EnrolTextPayload).passages, texts);

    const kept = await as("engineer").put("/api/phrases/passages").send({ texts: [texts[0], `Đoạn khác của ${run}.`] });
    assert.equal(kept.status, 200, kept.text);
    assert.equal((kept.body.rows as { id: string }[])[0].id, (changed.body.rows as { id: string }[])[0].id, "a passage that stays keeps its phrase");
    const dropped = await db.phrase.findFirstOrThrow({ where: { kind: "PASSAGE", text: texts[2] } });
    assert.equal(dropped.active, false, "one left out switches off and keeps its samples");
    assert.equal((await as("engineer").put("/api/phrases/passages").send({ texts: [...texts, "bốn"] })).status, 400, "three at most");
    assert.equal((await as("engineer").put("/api/phrases/passages").send({ texts: ["a".repeat(401)] })).status, 400, "400 characters at most");
    assert.equal((await as("engineer").patch(`/api/phrases/${dropped.id}`).send({ active: true })).status, 409, "never one at a time");
    const list = await as("engineer").get(`/api/phrases?search=${run}`);
    assert.ok(!(list.body.rows as { kind: string }[]).some((one) => one.kind === "PASSAGE"), "passages stay out of the phrases to record");

    const restored = await as("engineer").put("/api/phrases/passages").send({ texts });
    assert.equal(restored.status, 200, restored.text);
    const was = sent.length;
    await up(other, "status", { deviceId: other, state: "ONLINE", fw: "0.1.31" });
    assert.ok(sent.slice(was).some((one) => one.topic === "enrol" && one.deviceId === other), "a board coming online gets them again");
  });

  it("opens a person's enrolment: the board's commands round to ten, then the passages, each slot with its part and its seconds", async () => {
    const lan = await add(board, "Lan");
    assert.ok(lan.code);
    const opened = await ask(board, { op: "ENROL", code: lan.code });
    assert.deepEqual(opened, { op: "ENROL", state: "OPENED", code: lan.code });
    const plan = plans(board).at(-1);
    assert.ok(plan?.enrol, "the plan says whose enrolment is open");
    assert.equal(plan.people[plan.enrol.person]?.code, lan.code);
    const mine = plan.items.filter((one) => one.enrol);
    assert.deepEqual(
      mine.map((one) => [one.enrol, one.part, one.seconds]),
      [
        ...Array.from({ length: 10 }, (_, at) => ["COMMAND", at + 1, 8]),
        ["PASSAGE", 1, 30],
        ["PASSAGE", 2, 30],
        ["PASSAGE", 3, 30],
      ],
    );
    assert.deepEqual(
      mine.slice(0, 4).map((one) => [one.text, one.take]),
      [
        [`Vừng ơi, bật đèn ${run}`, 1],
        [`Vừng ơi, bật quạt ${run}`, 1],
        [`Vừng ơi, kéo rèm ${run}`, 1],
        [`Vừng ơi, bật đèn ${run}`, 2],
      ],
      "each line is the wake word then the command; a short set goes round again, each round its next take",
    );
    const again = await ask(board, { op: "ENROL", code: lan.code });
    assert.equal(again.state, "OPENED");
    assert.equal(await db.recordingSession.count({ where: { deviceId: board, purpose: "ENROL", closedAt: null } }), 1, "asked again, the same part");

    assert.deepEqual(await ask(board, { op: "ENROL", code: "spk_99999" }), { op: "ENROL", state: "NOT_FOUND" });
    const minh = await add(board, "Minh");
    assert.ok(minh.code);
    await db.consent.updateMany({ where: { speaker: { code: minh.code } }, data: { revokedAt: new Date() } });
    assert.deepEqual(await ask(board, { op: "ENROL", code: minh.code }), { op: "ENROL", state: "REFUSED" }, "no consent to be told apart");

    const hoa = await add(plain, "Hoa");
    assert.ok(hoa.code);
    assert.equal((await ask(plain, { op: "ENROL", code: hoa.code })).state, "OPENED");
    const kinds = (plans(plain).at(-1)?.items ?? []).filter((one) => one.enrol).map((one) => one.enrol);
    assert.ok(kinds.length === 10 && kinds.every((one) => one === "COMMAND"), "a board that records no takes gets the commands to say, no passage");
  });

  it("starts the commands over when left among them, and gives the part back when left among the passages", async () => {
    const tu = await add(board, "Tú");
    assert.ok(tu.code);
    const tuId = (await db.speaker.findUniqueOrThrow({ where: { code: tu.code } })).id;
    const openOf = () => db.recordingSession.findFirstOrThrow({ where: { speakerId: tuId, purpose: "ENROL", closedAt: null } });
    const slotsOf = async (sessionId: string) => {
      const session = await db.recordingSession.findUniqueOrThrow({ where: { id: sessionId } });
      const passages = new Set((await db.phrase.findMany({ where: { id: { in: session.phraseIds }, kind: "PASSAGE" } })).map((one) => one.id));
      const seen = new Map<string, number>();
      return session.phraseIds.map((phraseId) => {
        seen.set(phraseId, (seen.get(phraseId) ?? 0) + 1);
        return { phraseId, take: seen.get(phraseId) ?? 1, passage: passages.has(phraseId) };
      });
    };
    const mine = () => {
      const plan = plans(board).at(-1);
      assert.ok(plan?.enrol);
      assert.equal(plan.people[plan.enrol.person]?.code, tu.code);
      return plan.items.filter((one) => one.enrol && one.person === plan.enrol?.person).map((one) => [one.enrol, one.part]);
    };

    assert.equal((await ask(board, { op: "ENROL", code: tu.code })).state, "OPENED");
    const first = await openOf();
    for (const slot of (await slotsOf(first.id)).slice(0, 3)) {
      await sampleOf(first.id, slot.phraseId, slot.take, 1);
    }
    assert.equal((await ask(board, { op: "ENROL", code: tu.code })).state, "OPENED");
    const second = await openOf();
    assert.notEqual(second.id, first.id, "left after three commands: a fresh part");
    assert.ok((await db.recordingSession.findUniqueOrThrow({ where: { id: first.id } })).closedAt, "the part left is closed");
    assert.equal(await db.sample.count({ where: { sessionId: first.id } }), 3, "its commands stay samples");
    assert.equal(mine().filter(([kind]) => kind === "COMMAND").length, 10, "all ten commands again");

    const slots = await slotsOf(second.id);
    for (const slot of slots.filter((one) => !one.passage)) {
      await sampleOf(second.id, slot.phraseId, slot.take, 1);
    }
    const passage = slots.find((one) => one.passage);
    assert.ok(passage);
    await sampleOf(second.id, passage.phraseId, passage.take, 1);
    assert.equal((await ask(board, { op: "ENROL", code: tu.code })).state, "OPENED");
    assert.equal((await openOf()).id, second.id, "left among the passages: the same part");
    assert.deepEqual(mine(), [["PASSAGE", 2], ["PASSAGE", 3]], "only the passages not read yet");
  });

  it("makes a voiceprint once the passages are held, names a note's speaker among its board's people only, and forgets on a revoke", async () => {
    const lanCode = plans(board).at(-1)?.people.find((one) => one.name.startsWith("Lan"))?.code;
    assert.ok(lanCode);
    const lan = await db.speaker.findUniqueOrThrow({ where: { code: lanCode } });
    const session = await db.recordingSession.findFirstOrThrow({ where: { speakerId: lan.id, purpose: "ENROL" } });
    const passages = await db.phrase.findMany({ where: { id: { in: session.phraseIds }, kind: "PASSAGE" }, orderBy: { position: "asc" } });

    const early = await noteOf(board, 5);
    assert.equal(await namedOn(early), null, "no voiceprint yet: nobody named");

    const voiceprints = app.get(VoiceprintsService);
    await sampleOf(session.id, passages[0].id, 1, 5);
    await sampleOf(session.id, passages[1].id, 1, 5);
    await voiceprints.make({ sessionId: session.id });
    assert.equal(await db.voiceprint.count({ where: { speakerId: lan.id } }), 0, "a passage without a sample: no voiceprint");
    await sampleOf(session.id, passages[2].id, 1, 5);
    await voiceprints.make({ sessionId: session.id });
    const made = await db.voiceprint.findUniqueOrThrow({ where: { speakerId_model: { speakerId: lan.id, model: MODEL } } });
    assert.ok(Math.abs(bytesVector(made.vector)[5] - 1) < 1e-6, "the unit sum of the passages' embeddings");
    assert.equal(made.speechMs, 60000);
    assert.equal(await namedOn(early), lanCode, "the note that named nobody is scored again with the new voiceprint");

    // Somebody of another owner's board whose voice is the very one of this note: never named here.
    const nga = await add(other, "Nga");
    assert.ok(nga.code);
    const ngaId = (await db.speaker.findUniqueOrThrow({ where: { code: nga.code } })).id;
    await db.voiceprint.create({ data: { speakerId: ngaId, model: MODEL, vector: Buffer.from(new Float32Array(voice(9)).buffer), dims: DIMS, speechMs: 1, sampleIds: [] } });
    heard.set(9, voice(9, 5, 0.1));
    const theirs = await noteOf(board, 9);
    assert.notEqual(await namedOn(theirs), nga.code, "a person of another board is never named (negative control)");
    assert.equal(await namedOn(theirs), null, "too far from this board's people: nobody");
    heard.set(6, voice(5, 6, 0.5));
    const hers = await noteOf(board, 6);
    assert.equal(await namedOn(hers), lanCode, "near her voiceprint: her");

    const view = await as("owner").get(`/api/captures/${hers}`);
    assert.equal(view.status, 200, view.text);
    assert.equal(view.body.noteSpeaker?.code, lanCode, "the journal shows who spoke");

    await db.consent.updateMany({ where: { speakerId: lan.id }, data: { revokedAt: new Date() } });
    await app.get(VoiceprintsService).onRevoked(lan.id);
    assert.equal(await db.voiceprint.count({ where: { speakerId: lan.id } }), 0, "no consent to be told apart: no voiceprint");
    assert.equal(await namedOn(hers), null, "and no note in her name");
  });
});
