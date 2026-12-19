import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Queue } from "bullmq";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { SAMPLE_BUCKET } from "../src/modules/speakers/registry.service.js";
import { QUEUE_TOKEN, type Queues } from "../src/queue/queue.module.js";
import { QUEUE } from "../src/queue/queues.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const WAIT_MS = 15_000;
const POLL_MS = 100;
const RATE_HZ = 16000;
const ALIGN_MODEL = "mfa-v3.4.2+vietnamese_mfa@3.0.0";

type Who = "admin" | "engineer" | "user";
// What the stand-in asr service hears, told by the first PCM sample of the recording.
const HEARS = { exact: 1, wrong: 2, near: 3, nothing: 4 } as const;
type Hears = keyof typeof HEARS;

// A WAV the browser would send: 16 kHz, mono, 16 bit, its first sample naming what the stand-in hears.
function wav(hears: Hears, seconds = 1, rateHz = RATE_HZ): Buffer {
  const samples = Math.round(seconds * rateHz);
  const file = Buffer.alloc(44 + samples * 2);
  file.write("RIFF", 0, "ascii");
  file.writeUInt32LE(36 + samples * 2, 4);
  file.write("WAVEfmt ", 8, "ascii");
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rateHz, 24);
  file.writeUInt32LE(rateHz * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36, "ascii");
  file.writeUInt32LE(samples * 2, 40);
  randomBytes(samples * 2).copy(file, 44);
  file.writeInt16LE(HEARS[hears], 44);
  return file;
}

describe("phrases, speakers, recording sessions and checked samples (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let minio: MinioService;
  let queue: Queue;
  let asr: Server;
  let align: Server;
  const run = randomUUID().slice(0, 8);
  const users = {} as Record<Who, { id: string; token: string }>;
  const phraseIds: string[] = [];
  const speakerIds: string[] = [];
  let setId = "";

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(path).set("Authorization", `Bearer ${users[who].token}`),
    delete: (path: string) => request(app.getHttpServer()).delete(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const upload = (sessionId: string, slot: { phraseId: string; style: string; take: number }, file: Buffer) =>
    as("engineer")
      .post(`/api/recording/sessions/${sessionId}/samples?phraseId=${slot.phraseId}&style=${slot.style}&take=${slot.take}`)
      .set("Content-Type", "audio/wav")
      .send(file);

  // A stand-in for worker/asr /check: the phrase heard exactly, wrongly, nearly, or nothing at all.
  function checks(body: Buffer): { status: number; json: unknown } {
    const asked = JSON.parse(body.toString()) as { wav: string; expected: string };
    const hears = Buffer.from(asked.wav, "base64").readInt16LE(44);
    const said = asked.expected.toLowerCase();
    const heard = hears === HEARS.exact ? said : hears === HEARS.wrong ? "tắt quạt trần" : hears === HEARS.near ? `${said} nhé` : "";
    const cer = hears === HEARS.exact ? 0 : hears === HEARS.wrong ? 0.9 : hears === HEARS.near ? 0.3 : 1;
    const segments = heard ? [{ startMs: 100, endMs: 900, text: heard }] : [];
    const transcript = { text: heard, source: "ASR", model: "vinai/PhoWhisper-large@test", segments, words: [] };
    return { status: 200, json: { transcript, heard, said, cer } };
  }

  // A stand-in for worker/align: each written word 200 ms long.
  function aligns(body: Buffer): { status: number; json: unknown } {
    const asked = JSON.parse(body.toString()) as { texts: string[] };
    const lines = asked.texts.map((text) => ({
      words: text.split(" ").map((word, at) => ({ startMs: 200 + at * 200, endMs: 380 + at * 200, word })),
    }));
    return { status: 200, json: { model: ALIGN_MODEL, lines } };
  }

  function serve(answer: (body: Buffer) => { status: number; json: unknown }): Server {
    return createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (part: Buffer) => parts.push(part));
      req.on("end", () => {
        const { status, json } = answer(Buffer.concat(parts));
        res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(json));
      });
    });
  }

  async function settled(id: string, want: (status: string, transcript: { source?: string } | null) => boolean) {
    for (let waited = 0; waited < WAIT_MS; waited += POLL_MS) {
      const sample = await db.sample.findUniqueOrThrow({ where: { id } });
      if (want(sample.status, sample.transcript as { source?: string } | null)) {
        return sample;
      }
      await sleep(POLL_MS);
    }
    return db.sample.findUniqueOrThrow({ where: { id } });
  }

  before(async () => {
    asr = serve(checks);
    align = serve(aligns);
    await new Promise<void>((resolve) => asr.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => align.listen(0, "127.0.0.1", resolve));
    process.env.ASR_URL = `http://127.0.0.1:${(asr.address() as AddressInfo).port}`;
    process.env.ALIGN_URL = `http://127.0.0.1:${(align.address() as AddressInfo).port}`;
    process.env.QUEUE_PREFIX = `t8${run}`;
    process.env.SAMPLE_STYLES = "NORMAL,FAR";
    process.env.SAMPLE_TAKES = "1";
    process.env.SAMPLE_MAX_SECONDS = "3";
    void validateEnv();
    // ConfigModule reads the environment when app.module loads, so it loads after all of it is set.
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    minio = app.get(MinioService);
    queue = app.get<Queues>(QUEUE_TOKEN)[QUEUE.samples];
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [["admin", "ADMIN"], ["engineer", "ENGINEER"], ["user", "USER"]] as [Who, Role][]) {
      const email = `${who}-t8-${run}@test.local`;
      const phone = role === "USER" ? `09${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      assert.equal(login.status, 200, login.text);
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
    const set = await db.commandSet.create({
      data: {
        name: `bộ thử ${run}`,
        items: { create: [{ position: 0, commandId: `den_${run}`, text: `bật đèn ${run}` }, { position: 1, commandId: `quat_${run}`, text: `bật quạt ${run}` }] },
      },
    });
    setId = set.id;
  });

  after(async () => {
    await queue.obliterate({ force: true });
    for (const speaker of await db.speaker.findMany({ where: { id: { in: speakerIds } } })) {
      await minio.removePrefix(SAMPLE_BUCKET, `${speaker.code}/`);
    }
    await db.sample.deleteMany({ where: { speakerId: { in: speakerIds } } });
    await db.recordingSession.deleteMany({ where: { speakerId: { in: speakerIds } } });
    await db.consent.deleteMany({ where: { speakerId: { in: speakerIds } } });
    await db.speaker.deleteMany({ where: { id: { in: speakerIds } } });
    await db.phrase.deleteMany({ where: { OR: [{ id: { in: phraseIds } }, { text: { endsWith: run } }] } });
    await db.commandSet.deleteMany({ where: { id: setId } });
    const ids = Object.values(users).map((one) => one.id);
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
    await new Promise((resolve) => asr.close(resolve));
    await new Promise((resolve) => align.close(resolve));
  });

  it("keeps phrases one text per kind, has every set's commands by itself, and keeps a phrase with samples", async () => {
    const wake = await as("engineer").post("/api/phrases").send({ text: `  vừng   ơi ${run} `, kind: "WAKE" });
    assert.equal(wake.status, 200, wake.text);
    assert.equal(wake.body.text, `vừng ơi ${run}`, "spaces are squeezed");
    phraseIds.push(wake.body.id as string);
    const again = await as("engineer").post("/api/phrases").send({ text: `vừng ơi ${run}`, kind: "WAKE" });
    assert.equal(again.status, 409);
    assert.equal(again.body.message, "PHRASE_TAKEN");
    for (let saves = 0; saves < 2; saves += 1) {
      assert.equal((await as("engineer").patch(`/api/command-sets/${setId}`).send({ note: `lần ${saves}` })).status, 200);
    }
    const listed = await as("engineer").get(`/api/phrases?search=${run}`);
    assert.equal(listed.body.total, 3, "saving a set brings its commands, each once however often it is saved");
    const commands = (listed.body.rows as { id: string; kind: string; sets: { id: string }[] }[]).filter((one) => one.kind === "COMMAND");
    assert.deepEqual(commands.map((one) => one.sets.map((set) => set.id)), [[setId], [setId]]);
    phraseIds.push(...commands.map((one) => one.id));
    const ofSet = await as("engineer").get(`/api/phrases?setId=${setId}`);
    assert.deepEqual((ofSet.body.rows as { id: string }[]).map((one) => one.id).sort(), commands.map((one) => one.id).sort());
    const loose = await as("engineer").get(`/api/phrases?setId=none&search=${run}`);
    assert.equal(loose.body.total, 0, "nothing of this run is outside a set");
    const held = await as("engineer").delete(`/api/phrases/${commands[0].id}`);
    assert.deepEqual([held.status, held.body.message], [409, "PHRASE_IN_SET"], "it would come back with the next save");
    const choices = await as("engineer").get("/api/phrases/choices");
    const mine = (choices.body.sets as { id: string; phrases: { id: string }[] }[]).find((one) => one.id === setId);
    assert.deepEqual(mine?.phrases.map((one) => one.id).sort(), commands.map((one) => one.id).sort());
    const counts = await as("engineer").get("/api/phrases/counts");
    assert.equal((counts.body.sets as { id: string; count: number }[]).find((one) => one.id === setId)?.count, 2);
    assert.equal((await as("user").get("/api/phrases")).status, 403);
  });

  it("gives each speaker a code of their own and lets only a valid consent record", async () => {
    const consent = { purposes: ["TRAINING"], scope: "Thu câu lệnh để học", signedOn: "2026-01-01" };
    const valid = await as("engineer").post("/api/speakers").send({ name: `An ${run}`, region: "BAC", consent });
    assert.equal(valid.status, 200, valid.text);
    assert.match(valid.body.code as string, /^spk_\d{3,}$/);
    assert.equal(valid.body.consent, "VALID");
    speakerIds.push(valid.body.id as string);
    const lapsed = await as("engineer").post("/api/speakers").send({ name: `Bình ${run}`, consent: { ...consent, signedOn: "2020-01-01", expiresOn: "2021-01-01" } });
    assert.equal(lapsed.body.consent, "EXPIRED");
    assert.notEqual(lapsed.body.code, valid.body.code);
    speakerIds.push(lapsed.body.id as string);
    const refused = await as("engineer").post("/api/recording/sessions").send({ speakerId: lapsed.body.id });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.message, "CONSENT_MISSING");
    const onlyValid = await as("engineer").get(`/api/speakers?consent=VALID&search=${run}`);
    assert.deepEqual((onlyValid.body.rows as { id: string }[]).map((one) => one.id), [valid.body.id]);
  });

  it("checks each sample against its phrase: accepted, rejected with its reason, or left for a person", async () => {
    const [speakerId] = speakerIds;
    const opened = await as("engineer").post("/api/recording/sessions").send({ speakerId, phraseIds: phraseIds.slice(0, 2) });
    assert.equal(opened.status, 200, opened.text);
    assert.deepEqual(opened.body.styles, ["NORMAL", "FAR"]);
    assert.equal(opened.body.total, 4, "two phrases, two styles, one take");
    assert.deepEqual(
      (opened.body.slots as { style: string }[]).map((one) => one.style),
      ["NORMAL", "NORMAL", "FAR", "FAR"],
      "every phrase in one style before the next",
    );
    assert.deepEqual((await as("engineer").get("/api/recording/sessions/defaults")).body, { styles: ["NORMAL", "FAR"], takes: 1 });
    const picked = await as("engineer").post("/api/recording/sessions").send({ speakerId, phraseIds: phraseIds.slice(0, 1), styles: ["LOW_PITCH"], takes: 3 });
    assert.deepEqual([picked.status, picked.body.styles, picked.body.takes, picked.body.total], [200, ["LOW_PITCH"], 3, 3], picked.text);
    assert.equal((await as("engineer").post(`/api/recording/sessions/${picked.body.id as string}/close`)).status, 200);
    const sessionId = opened.body.id as string;
    const [wake, command] = phraseIds;
    const exact = await upload(sessionId, { phraseId: wake, style: "NORMAL", take: 1 }, wav("exact"));
    assert.equal(exact.status, 200, exact.text);
    assert.equal(exact.body.status, "PENDING");
    const wrong = await upload(sessionId, { phraseId: wake, style: "FAR", take: 1 }, wav("wrong"));
    const near = await upload(sessionId, { phraseId: command, style: "NORMAL", take: 1 }, wav("near"));
    const nothing = await upload(sessionId, { phraseId: command, style: "FAR", take: 1 }, wav("nothing"));
    const accepted = await settled(exact.body.id as string, (status, transcript) => status === "ACCEPTED" && transcript?.source === "PHRASE");
    assert.equal(accepted.status, "ACCEPTED");
    assert.equal((accepted.transcript as { model: string }).model, ALIGN_MODEL, "an accepted sample is timed by its phrase");
    const turnedDown = await settled(wrong.body.id as string, (status) => status !== "PENDING");
    assert.deepEqual([turnedDown.status, turnedDown.reason], ["REJECTED", "WRONG_WORDS"]);
    assert.equal((await settled(near.body.id as string, (status) => status !== "PENDING")).status, "REVIEW");
    const silent = await settled(nothing.body.id as string, (status) => status !== "PENDING");
    assert.deepEqual([silent.status, silent.reason], ["REJECTED", "NOTHING_HEARD"]);
    const taken = await upload(sessionId, { phraseId: wake, style: "NORMAL", take: 1 }, wav("exact"));
    assert.equal(taken.status, 409);
    assert.equal(taken.body.message, "SLOT_TAKEN");
    const slow = await upload(sessionId, { phraseId: wake, style: "FAR", take: 1 }, wav("exact", 1, 8000));
    assert.equal(slow.status, 400);
    assert.equal(slow.body.message, "WAV_INVALID");
    const long = await upload(sessionId, { phraseId: wake, style: "FAR", take: 1 }, wav("exact", 3.05));
    assert.equal(long.body.message, "WAV_TOO_LONG");
    const again = await upload(sessionId, { phraseId: wake, style: "FAR", take: 1 }, wav("exact"));
    assert.equal(again.status, 200, "a rejected slot is read again");
    await settled(again.body.id as string, (status) => status === "ACCEPTED");
    assert.equal((await db.recordingSession.findUniqueOrThrow({ where: { id: sessionId } })).closedAt, null);
    const last = await upload(sessionId, { phraseId: command, style: "FAR", take: 1 }, wav("exact"));
    await settled(last.body.id as string, (status) => status === "ACCEPTED");
    const session = await as("engineer").get(`/api/recording/sessions/${sessionId}`);
    assert.equal(session.body.done, 4);
    assert.ok(session.body.closedAt, "a session closes once every slot holds a sample accepted or waiting for a person");
    const counts = await as("engineer").get(`/api/samples/counts?sessionId=${sessionId}`);
    assert.deepEqual([counts.body.ACCEPTED, counts.body.REJECTED, counts.body.REVIEW], [3, 2, 1]);
  });

  it("checks, times and shows a command after its session's lead, as an enrolment says the wake word ahead of it", async () => {
    const [speakerId] = speakerIds;
    const [wake, command] = phraseIds;
    const asked = { speakerId, phraseIds: [wake, command], styles: ["NORMAL"], takes: 1 };
    const opened = await as("engineer").post("/api/recording/sessions").send(asked);
    assert.equal(opened.status, 200, opened.text);
    const sessionId = opened.body.id as string;
    await db.recordingSession.update({ where: { id: sessionId }, data: { lead: "vừng ơi" } });
    const told = await upload(sessionId, { phraseId: command, style: "NORMAL", take: 1 }, wav("exact"));
    const other = await upload(sessionId, { phraseId: wake, style: "NORMAL", take: 1 }, wav("exact"));
    const led = await settled(told.body.id as string, (status, transcript) => status === "ACCEPTED" && transcript?.source === "PHRASE");
    const text = (await db.phrase.findUniqueOrThrow({ where: { id: command } })).text;
    assert.equal(led.heard, `vừng ơi ${text}`.toLowerCase(), "the speech service is asked for the whole line");
    const words = (led.transcript as { words: { word: string }[] }).words.map((one) => one.word);
    assert.deepEqual(words, `vừng ơi ${text}`.split(" "), "and the aligner times every word of it");
    assert.equal((await as("engineer").get(`/api/samples/${led.id}`)).body.phrase.text, `vừng ơi ${text}`);
    const plain = await settled(other.body.id as string, (status) => status === "ACCEPTED");
    const word = (await db.phrase.findUniqueOrThrow({ where: { id: wake } })).text;
    assert.equal(plain.heard, word.toLowerCase(), "any other kind of phrase stands alone (negative control)");
  });

  it("serves a sample's WAV on its signed link only, and lets a person accept a sample left for review", async () => {
    const waiting = await db.sample.findFirstOrThrow({ where: { speakerId: speakerIds[0], status: "REVIEW" } });
    const detail = await as("engineer").get(`/api/samples/${waiting.id}`);
    const link = `/api${detail.body.audioLink as string}`;
    const heard = await request(app.getHttpServer()).get(link).buffer(true);
    assert.equal(heard.status, 200);
    assert.equal(Number(heard.headers["content-length"]), waiting.sizeBytes);
    assert.equal((await request(app.getHttpServer()).get(`${link.slice(0, -2)}xx`)).status, 404);
    const reviewed = await as("engineer").post("/api/samples/review").send({ ids: [waiting.id], decision: "ACCEPT" });
    assert.deepEqual(reviewed.body, { changed: 1 });
    const timed = await settled(waiting.id, (status, transcript) => status === "ACCEPTED" && transcript?.source === "PHRASE");
    assert.equal(timed.reviewedById, users.engineer.id);
    assert.equal((timed.transcript as { source: string }).source, "PHRASE");
    const audit = await db.auditLog.findFirst({ where: { action: "sample.review", actorId: users.engineer.id } });
    assert.ok(audit);
  });

  it("erases a voice on request, ADMIN only: every sample and file gone, the code kept", async () => {
    const [speakerId] = speakerIds;
    const speaker = await db.speaker.findUniqueOrThrow({ where: { id: speakerId } });
    assert.equal((await as("engineer").post(`/api/speakers/${speakerId}/erase`)).status, 403);
    const erased = await as("admin").post(`/api/speakers/${speakerId}/erase`);
    assert.equal(erased.status, 200, erased.text);
    assert.equal(erased.body.samples, 8);
    assert.equal(erased.body.files, 8);
    assert.equal(await db.sample.count({ where: { speakerId } }), 0);
    const after = await as("engineer").get(`/api/speakers/${speakerId}`);
    assert.deepEqual([after.body.name, after.body.code, after.body.consent], [null, speaker.code, "REVOKED"]);
    assert.equal((await as("engineer").post("/api/recording/sessions").send({ speakerId })).status, 404);
    assert.equal((await minio.removePrefix(SAMPLE_BUCKET, `${speaker.code}/`)), 0, "no file of theirs is left");
  });
});
