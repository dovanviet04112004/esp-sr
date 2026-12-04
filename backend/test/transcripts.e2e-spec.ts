import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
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

describe("journal notes timed to the second through the transcribe queue (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let minio: MinioService;
  let queue: Queue;
  let asr: Server;
  const run = randomUUID().slice(0, 8);
  const deviceId = `sr-t39-${run}`;
  const wavs: Record<Note, Buffer> = { good: randomBytes(640), flaky: randomBytes(640), bad: randomBytes(640) };
  const ids = {} as Record<Note, string>;
  const calls: Record<Note, number> = { good: 0, flaky: 0, bad: 0 };
  let admin = { id: "", token: "" };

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
    await db.device.create({ data: { deviceId, status: "ACTIVE", online: true, chip: "esp32s3", board: "C" } });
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
    await db.auditLog.deleteMany({ where: { actorId: admin.id } });
    await db.user.deleteMany({ where: { id: admin.id } });
    await app.close();
    await new Promise((resolve) => asr.close(resolve));
  });

  it("keeps a note's words and their times on the capture and serves them with its detail", async () => {
    await app.get(TranscribeService).ask(ids.good);
    const held = await settled(ids.good);
    assert.equal(held.failed, null);
    assert.deepEqual(held.transcript, HEARD);
    assert.equal(held.noteText, HEARD.text);
    const detail = await request(app.getHttpServer()).get(`/api/captures/${ids.good}`).set("Authorization", `Bearer ${admin.token}`);
    assert.equal(detail.status, 200, detail.text);
    assert.deepEqual(detail.body.transcript, HEARD);
  });

  it("tries a note again while the asr service is down, and queues a waiting note once", async () => {
    await app.get(TranscribeService).ask(ids.flaky);
    await app.get(TranscribeService).ask(ids.flaky);
    const held = await settled(ids.flaky);
    assert.equal(held.failed, null);
    assert.deepEqual(held.transcript, HEARD);
    assert.equal(calls.flaky, 2, "one refusal, one answer: the second ask joined the waiting job");
  });

  it("keeps nothing of an answer off the transcript contract", async () => {
    await app.get(TranscribeService).ask(ids.bad);
    const held = await settled(ids.bad);
    assert.equal(held.transcript, null);
    assert.equal(held.noteText, null);
    assert.equal(held.failed, "TRANSCRIPT_INVALID");
    assert.equal(calls.bad, 1, "an answer off the contract is not asked for again");
  });
});
