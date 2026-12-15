import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { Prisma } from "@prisma/client";
import type { Queue } from "bullmq";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import type { TranscriptPayload } from "../src/common/generated/transcript.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { CAPTURE_BUCKET } from "../src/modules/captures/capture-intake.service.js";
import { TranscribeService } from "../src/modules/captures/transcribe.service.js";
import { QUEUE_TOKEN, type Queues } from "../src/queue/queue.module.js";
import { QUEUE } from "../src/queue/queues.js";

const PASSWORD = "mot-mat-khau-thu-dai";
// Long enough for the queue's first retry, which waits a second.
const WAIT_MS = 15_000;
const POLL_MS = 100;

type Note = "good" | "flaky" | "bad";
type Line = { words: { startMs: number; endMs: number; word: string }[] };

const ALIGN_MODEL = "mfa-v3.4.2+vietnamese_mfa@3.0.0";
// A text with this word is not what the recording says, so the stand-in aligner refuses it, as the real one would.
const NOT_SAID = "khong-noi";
const WORD_MS = 300;
const GAP_MS = 50;

const HEARD: TranscriptPayload = {
  text: "lúa phía đông đã trổ đều",
  source: "ASR",
  model: "vinai/PhoWhisper-large@b9136a44b5f2ca664bd0b8f74baecf1715f6eeeb+int8_float16",
  segments: [{ startMs: 300, endMs: 2100, text: "lúa phía đông đã trổ đều" }],
  words: [
    { startMs: 300, endMs: 560, word: "lúa", segment: 0 },
    { startMs: 560, endMs: 900, word: "phía", segment: 0 },
    { startMs: 900, endMs: 1250, word: "đông", segment: 0 },
    { startMs: 1250, endMs: 1500, word: "đã", segment: 0 },
    { startMs: 1500, endMs: 1800, word: "trổ", segment: 0 },
    { startMs: 1800, endMs: 2100, word: "đều", segment: 0 },
  ],
};

// Each written word of each line in turn, as worker/align answers: every word WORD_MS long from 400 ms on.
function alignedOf(texts: string[]): Line[] {
  let at = 400;
  return texts.map((text) => ({
    words: text.split(/\s+/).filter(Boolean).map((word) => {
      at += WORD_MS;
      return { startMs: at - WORD_MS, endMs: at - GAP_MS, word };
    }),
  }));
}

function timedBy(heard: TranscriptPayload, lines: Line[]): Pick<TranscriptPayload, "segments" | "words"> {
  return {
    segments: heard.segments.map((line, at) => ({ ...line, startMs: lines[at].words[0].startMs, endMs: lines[at].words.at(-1)?.endMs ?? 0 })),
    words: lines.flatMap((line, segment) => line.words.map((word) => ({ ...word, segment }))),
  };
}

describe("journal notes timed to the second through the transcribe queue (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let minio: MinioService;
  let queue: Queue;
  let asr: Server;
  let align: Server;
  let alignDown = false;
  // Holds the aligner's answer until a case has seen the words the asr service put on the note alone.
  let alignHeld: Promise<void> | null = null;
  let alignAsks = 0;
  const run = randomUUID().slice(0, 8);
  const deviceId = `sr-t39-${run}`;
  const wavs: Record<Note, Buffer> = { good: randomBytes(640), flaky: randomBytes(640), bad: randomBytes(640) };
  const ids = {} as Record<Note, string>;
  const calls: Record<Note, number> = { good: 0, flaky: 0, bad: 0 };
  let admin = { id: "", token: "" };
  let owner = { id: "", token: "" };

  // A stand-in for worker/asr: right for the good note, down once for the flaky one, off the contract for the bad one.
  function answer(body: Buffer): { status: number; json: unknown } {
    const note = (Object.keys(wavs) as Note[]).find((one) => wavs[one].equals(body));
    if (!note) {
      return { status: 400, json: { message: "WAV_INVALID" } };
    }
    calls[note] += 1;
    if (note === "flaky" && calls.flaky === 1) {
      return { status: 503, json: { message: "LOADING" } };
    }
    return note === "bad" ? { status: 200, json: { ...HEARD, source: "ROBOT" } } : { status: 200, json: HEARD };
  }

  // A stand-in for worker/align: the flaky note's text never fits it, and NOT_SAID never fits any recording.
  function aligns(body: Buffer): { status: number; json: unknown } {
    const asked = JSON.parse(body.toString()) as { wav: string; texts: string[] };
    const wav = Buffer.from(asked.wav, "base64");
    if (alignDown) {
      return { status: 500, json: { message: "MFA_CRASHED" } };
    }
    if (wavs.flaky.equals(wav) || asked.texts.some((text) => text.includes(NOT_SAID))) {
      return { status: 422, json: { message: "ALIGN_FAILED" } };
    }
    return { status: 200, json: { model: ALIGN_MODEL, lines: alignedOf(asked.texts) } };
  }

  const put = (id: string, token: string, texts: string[]) =>
    request(app.getHttpServer()).put(`/api/captures/${id}/transcript`).set("Authorization", `Bearer ${token}`).send({ texts });

  async function settled(id: string): Promise<{ transcript: unknown; noteText: string | null; failed: string | null }> {
    for (let waited = 0; waited < WAIT_MS; waited += POLL_MS) {
      const capture = await db.capture.findUniqueOrThrow({ where: { id }, select: { transcript: true, noteText: true } });
      const job = await queue.getJob(id);
      const failed = job && (await job.isFailed()) ? job.failedReason : null;
      if (capture.transcript !== null || failed) {
        return { ...capture, failed };
      }
      await sleep(POLL_MS);
    }
    return { transcript: null, noteText: null, failed: null };
  }

  // The note's transcript once a realign job has put the aligner's answer, or its refusal, on it.
  async function timedOnce(id: string): Promise<TranscriptPayload> {
    for (let waited = 0; waited < WAIT_MS; waited += POLL_MS) {
      const { transcript } = await db.capture.findUniqueOrThrow({ where: { id }, select: { transcript: true } });
      if ((transcript as unknown as TranscriptPayload | null)?.model.includes("|")) {
        return transcript as unknown as TranscriptPayload;
      }
      await sleep(POLL_MS);
    }
    throw new Error(`note ${id} never aligned`);
  }

  function holdAligner(): () => void {
    let release = () => {};
    alignHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      alignHeld = null;
      release();
    };
  }

  before(async () => {
    asr = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (part: Buffer) => parts.push(part));
      req.on("end", () => {
        const { status, json } = answer(Buffer.concat(parts));
        res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(json));
      });
    });
    await new Promise<void>((resolve) => asr.listen(0, "127.0.0.1", resolve));
    process.env.ASR_URL = `http://127.0.0.1:${(asr.address() as AddressInfo).port}`;
    align = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (part: Buffer) => parts.push(part));
      req.on("end", () => {
        alignAsks += 1;
        void (alignHeld ?? Promise.resolve()).then(() => {
          const { status, json } = aligns(Buffer.concat(parts));
          res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(json));
        });
      });
    });
    await new Promise<void>((resolve) => align.listen(0, "127.0.0.1", resolve));
    process.env.ALIGN_URL = `http://127.0.0.1:${(align.address() as AddressInfo).port}`;
    process.env.QUEUE_PREFIX = `t39${run}`;
    void validateEnv();
    // ConfigModule reads the environment when app.module loads, so it loads after both are set.
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    minio = app.get(MinioService);
    queue = app.get<Queues>(QUEUE_TOKEN)[QUEUE.transcribe];
    const email = `admin-t39-${run}@test.local`;
    const user = await db.user.create({ data: { email, name: `admin ${run}`, role: "ADMIN", passwordHash: await hashPassword(PASSWORD) } });
    const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
    admin = { id: user.id, token: login.body.accessToken as string };
    const ownerEmail = `owner-t39-${run}@test.local`;
    const ownerUser = await db.user.create({ data: { email: ownerEmail, name: `owner ${run}`, role: "USER", passwordHash: await hashPassword(PASSWORD) } });
    const ownerLogin = await request(app.getHttpServer()).post("/api/auth/login").send({ login: ownerEmail, password: PASSWORD });
    owner = { id: ownerUser.id, token: ownerLogin.body.accessToken as string };
    await db.device.create({ data: { deviceId, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: owner.id } });
    let seq = 0;
    for (const note of Object.keys(wavs) as Note[]) {
      const noteKey = `${deviceId}/${note}-${run}`;
      await minio.store(CAPTURE_BUCKET, noteKey, wavs[note]);
      seq += 1;
      const at = new Date();
      const made = await db.capture.create({
        data: {
          deviceId,
          boot: 1n,
          captureSeq: BigInt(seq),
          uptimeMs: BigInt(seq * 1000),
          mode: "JOURNAL",
          clock: "RECEIVED",
          listedAt: at,
          late: false,
          imageBytes: 0,
          noteBytes: wavs[note].length,
          noteMs: 2100,
          noteDropped: 0,
          noteKey,
          receivedAt: at,
        },
      });
      ids[note] = made.id;
    }
  });

  after(async () => {
    await queue.obliterate({ force: true });
    await db.capture.deleteMany({ where: { deviceId } });
    await db.device.deleteMany({ where: { deviceId } });
    await minio.remove(CAPTURE_BUCKET, (Object.keys(wavs) as Note[]).map((note) => `${deviceId}/${note}-${run}`));
    await db.auditLog.deleteMany({ where: { actorId: { in: [admin.id, owner.id] } } });
    await db.user.deleteMany({ where: { id: { in: [admin.id, owner.id] } } });
    await app.close();
    await new Promise((resolve) => asr.close(resolve));
    await new Promise((resolve) => align.close(resolve));
  });

  it("puts a note's words on the capture at once, the aligner's times after, and serves them with its detail", async () => {
    const release = holdAligner();
    await app.get(TranscribeService).ask(ids.good);
    const held = await settled(ids.good);
    assert.equal(held.failed, null);
    assert.deepEqual(held.transcript, HEARD, "the asr service's words and times, before the aligner answers");
    assert.equal(held.noteText, HEARD.text);
    release();
    const timedHeard = { ...HEARD, ...timedBy(HEARD, alignedOf([HEARD.text])), model: `${HEARD.model}|${ALIGN_MODEL}` };
    assert.deepEqual(await timedOnce(ids.good), timedHeard, "Whisper's text, the aligner's times, both models named");
    const detail = await request(app.getHttpServer()).get(`/api/captures/${ids.good}`).set("Authorization", `Bearer ${admin.token}`);
    assert.equal(detail.status, 200, detail.text);
    assert.deepEqual(detail.body.transcript, timedHeard);
  });

  it("hears a note again once its words are cleared, though its finished job still holds the note's id", async () => {
    const asked = calls.good;
    await db.capture.update({ where: { id: ids.good }, data: { transcript: Prisma.DbNull, noteText: null } });
    await app.get(TranscribeService).ask(ids.good);
    const held = await settled(ids.good);
    assert.equal(held.failed, null);
    assert.notEqual(held.transcript, null, "the cleared note has its words back");
    assert.equal(calls.good, asked + 1, "the asr service heard it once more");
  });

  it("tries a note again while the asr service is down, queues a waiting note once, and keeps Whisper's times the aligner refuses", async () => {
    const release = holdAligner();
    await app.get(TranscribeService).ask(ids.flaky);
    await app.get(TranscribeService).ask(ids.flaky);
    const held = await settled(ids.flaky);
    assert.equal(held.failed, null);
    assert.deepEqual(held.transcript, HEARD);
    assert.equal(calls.flaky, 2, "one refusal, one answer: the second ask joined the waiting job");
    release();
    const refused = await timedOnce(ids.flaky);
    assert.equal(refused.model, `${HEARD.model}|unaligned`);
    assert.deepEqual(refused.words, HEARD.words, "the words keep the asr service's times");
  });

  it("aligns a person's lines again and keeps them as PERSON, with an audit row", async () => {
    const texts = ["lúa phía Tây đã trổ đều, 12 sào"];
    const res = await put(ids.good, admin.token, texts);
    assert.equal(res.status, 200, res.text);
    const expected: TranscriptPayload = { ...HEARD, text: texts[0], segments: [{ ...HEARD.segments[0], text: texts[0] }], source: "PERSON", model: ALIGN_MODEL };
    assert.deepEqual(res.body, { ...expected, ...timedBy(expected, alignedOf(texts)) });
    const held = await db.capture.findUniqueOrThrow({ where: { id: ids.good }, select: { transcript: true, noteText: true } });
    assert.deepEqual(held.transcript, res.body);
    assert.equal(held.noteText, texts[0], "the search reads the corrected text");
    const audit = await db.auditLog.findFirst({ where: { action: "transcript.edit", subjectId: ids.good } });
    assert.equal(audit?.actorId, admin.id);
  });

  it("keeps nothing of a correction the aligner refuses or cannot take, nor of one with the wrong line count", async () => {
    const before = (await db.capture.findUniqueOrThrow({ where: { id: ids.good }, select: { transcript: true } })).transcript;
    const refused = await put(ids.good, admin.token, [`lúa ${NOT_SAID}`]);
    assert.equal(refused.status, 422, refused.text);
    assert.equal(refused.body.message, "ALIGN_FAILED");
    alignDown = true;
    const down = await put(ids.good, admin.token, ["lúa phía đông"]);
    alignDown = false;
    assert.equal(down.status, 503, down.text);
    assert.equal(down.body.message, "DEPENDENCY_DOWN");
    const counted = await put(ids.good, admin.token, ["một dòng", "hai dòng"]);
    assert.equal(counted.status, 400, counted.text);
    assert.equal(counted.body.message, "TRANSCRIPT_LINES_MISMATCH");
    const blank = await put(ids.good, admin.token, ["   "]);
    assert.equal(blank.status, 400, "a line of spaces is no text");
    const after = (await db.capture.findUniqueOrThrow({ where: { id: ids.good }, select: { transcript: true } })).transcript;
    assert.deepEqual(after, before);
  });

  it("lets only staff correct subtitles, the board's owner included", async () => {
    const res = await put(ids.good, owner.token, ["lúa phía đông"]);
    assert.equal(res.status, 403, res.text);
  });

  it("keeps nothing of an answer off the transcript contract", async () => {
    await app.get(TranscribeService).ask(ids.bad);
    const held = await settled(ids.bad);
    assert.equal(held.transcript, null);
    assert.equal(held.noteText, null);
    assert.equal(held.failed, "TRANSCRIPT_INVALID");
    assert.equal(calls.bad, 1, "an answer off the contract is not asked for again");
  });

  it("keeps a person's correction saved while the aligner was still timing the asr words", async () => {
    for (let waited = 0; waited < WAIT_MS; waited += POLL_MS) {
      const counts = await queue.getJobCounts("active", "waiting", "delayed");
      if (counts.active + counts.waiting + counts.delayed === 0) {
        break;
      }
      await sleep(POLL_MS);
    }
    const release = holdAligner();
    await db.capture.update({ where: { id: ids.good }, data: { transcript: Prisma.DbNull, noteText: null } });
    const asks = alignAsks;
    await app.get(TranscribeService).ask(ids.good);
    for (let waited = 0; waited < WAIT_MS && alignAsks === asks; waited += POLL_MS) {
      await sleep(POLL_MS);
    }
    assert.equal(alignAsks, asks + 1, "the realign job is waiting on the aligner");
    const person: TranscriptPayload = { ...HEARD, source: "PERSON", model: ALIGN_MODEL };
    await db.capture.update({ where: { id: ids.good }, data: { transcript: person as unknown as Prisma.InputJsonValue } });
    release();
    const job = await queue.getJob(`realign-${ids.good}`);
    for (let waited = 0; waited < WAIT_MS && !(await job?.isCompleted()); waited += POLL_MS) {
      await sleep(POLL_MS);
    }
    assert.equal(await job?.isCompleted(), true, "the realign job ran to its end");
    const after = (await db.capture.findUniqueOrThrow({ where: { id: ids.good }, select: { transcript: true } })).transcript;
    assert.deepEqual(after, person, "the aligner's late times do not overwrite the person's words");
  });

  it("aligns again a note heard while the aligner was away, and marks one it refuses so it is not asked twice", async () => {
    const refusedText = `${HEARD.text} ${NOT_SAID}`;
    const unheard = { ...HEARD, segments: [{ ...HEARD.segments[0], text: refusedText }], text: refusedText };
    await db.capture.update({ where: { id: ids.good }, data: { transcript: HEARD as unknown as Prisma.InputJsonValue } });
    await db.capture.update({ where: { id: ids.bad }, data: { transcript: unheard as unknown as Prisma.InputJsonValue } });
    await app.get(TranscribeService).sweep();
    const modelOf = async (id: string) =>
      ((await db.capture.findUniqueOrThrow({ where: { id }, select: { transcript: true } })).transcript as unknown as TranscriptPayload).model;
    for (let waited = 0; waited < WAIT_MS && !((await modelOf(ids.good)).includes("|") && (await modelOf(ids.bad)).includes("|")); waited += POLL_MS) {
      await sleep(POLL_MS);
    }
    const good = (await db.capture.findUniqueOrThrow({ where: { id: ids.good }, select: { transcript: true } })).transcript;
    assert.deepEqual(good, { ...HEARD, ...timedBy(HEARD, alignedOf([HEARD.text])), model: `${HEARD.model}|${ALIGN_MODEL}` }, "Whisper's words, the aligner's times");
    const bad = (await db.capture.findUniqueOrThrow({ where: { id: ids.bad }, select: { transcript: true } })).transcript as unknown as TranscriptPayload;
    assert.equal(bad.model, `${HEARD.model}|unaligned`);
    assert.deepEqual(bad.words, HEARD.words, "a refused note keeps Whisper's times");
    const asked = calls.good;
    await app.get(TranscribeService).sweep();
    await sleep(POLL_MS * 5);
    assert.equal(calls.good, asked, "aligning again never hears the note again");
    assert.equal(await modelOf(ids.bad), `${HEARD.model}|unaligned`, "a marked note is not asked again");
  });
});
