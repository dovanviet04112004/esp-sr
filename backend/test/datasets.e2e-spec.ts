import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { ConsentPurpose, Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MANIFEST_BUCKET } from "../src/modules/datasets/datasets.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const SIGNED = new Date("2026-01-01T00:00:00.000Z");
const ALIGNED = { startMs: 200, endMs: 600, word: "vừng", segment: 0 };

type Who = "admin" | "engineer" | "user";
type Role3 = "TRAIN" | "VAL" | "TEST";

describe("datasets frozen from accepted samples (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let minio: MinioService;
  const run = randomUUID().replace(/-/g, "").slice(0, 8);
  const name = `t_${run}`;
  const users = {} as Record<Who, { id: string; token: string }>;
  const speakers: { id: string; code: string }[] = [];
  const worker = `t-dataset-${run}`;
  const boards = [`sr-dsa-${run}`, `sr-dsb-${run}`];
  let phraseId = "";
  let otherPhraseId = "";
  let samples = 0;

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
    put: (path: string) => request(app.getHttpServer()).put(path).set("Authorization", `Bearer ${users[who].token}`),
  });

  async function speaker(purposes: ConsentPurpose[], revoked = false): Promise<{ id: string; code: string }> {
    const code = `spk_9${randomBytes(4).readUInt32BE(0).toString().padStart(9, "0").slice(-8)}`;
    const made = await db.speaker.create({ data: { code, name: `Người ${code}` } });
    await db.consent.create({
      data: { speakerId: made.id, purposes, scope: "thử", signedOn: SIGNED, revokedAt: revoked ? new Date() : null },
    });
    speakers.push({ id: made.id, code });
    return { id: made.id, code };
  }

  async function sample(who: { id: string; code: string }, transcript: object | null, phrase = phraseId, deviceId?: string): Promise<string> {
    samples += 1;
    const sha256 = createHash("sha256").update(`${run}-${samples}`).digest("hex");
    const made = await db.sample.create({
      data: {
        ...(deviceId ? { source: "BOARD" as const, deviceId } : { source: "BROWSER" as const }),
        speakerId: who.id,
        phraseId: phrase,
        objectKey: `${who.code}/${run}/${samples}.wav`,
        sha256,
        sizeBytes: 32044,
        durationMs: 1000,
        rateHz: 16000,
        channels: 1,
        status: "ACCEPTED",
        transcript: transcript ?? undefined,
      },
    });
    return made.id;
  }

  const phraseTranscript = { text: "vừng ơi", source: "PHRASE", model: "mfa@t", segments: [], words: [ALIGNED] };
  const rule = (extra: object = {}) => ({ name, speakerIds: speakers.map((one) => one.id), ...extra });

  before(async () => {
    void validateEnv();
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    minio = app.get(MinioService);
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [["admin", "ADMIN"], ["engineer", "ENGINEER"], ["user", "USER"]] as [Who, Role][]) {
      const email = `${who}-t16-${run}@test.local`;
      const phone = role === "USER" ? `06${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
    phraseId = (await db.phrase.create({ data: { text: `vừng ơi ${run}`, kind: "WAKE" } })).id;
    otherPhraseId = (await db.phrase.create({ data: { text: `bật đèn ${run}`, kind: "COMMAND", commandId: "bat_den" } })).id;
  });

  after(async () => {
    const datasets = await db.dataset.findMany({ where: { name }, select: { id: true, version: true } });
    for (const one of datasets) {
      await minio.removePrefix(MANIFEST_BUCKET, `${name}_v${one.version}/`);
    }
    await db.job.deleteMany({ where: { goal: "app-split", params: { hasSome: datasets.map((one) => `DATASET=${name}_v${one.version}`) } } });
    await db.dataset.deleteMany({ where: { name: { in: [name, `${name}_room`, `${name}_room2`] } } });
    await db.worker.deleteMany({ where: { name: { in: [worker, `${worker}-join`] } } });
    const speakerIds = speakers.map((one) => one.id);
    await db.sample.deleteMany({ where: { speakerId: { in: speakerIds } } });
    await db.consent.deleteMany({ where: { speakerId: { in: speakerIds } } });
    await db.speaker.deleteMany({ where: { id: { in: speakerIds } } });
    await db.phrase.deleteMany({ where: { id: { in: [phraseId, otherPhraseId] } } });
    await db.device.deleteMany({ where: { deviceId: { in: boards } } });
    const ids = Object.values(users).map((one) => one.id);
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("previews a split by speaker and consent, then freezes it with its manifest in MinIO", async () => {
    for (let k = 0; k < 4; k += 1) {
      const both = await speaker(["TRAINING", "EVALUATION"]);
      await sample(both, phraseTranscript);
      await sample(both, phraseTranscript);
    }
    const tester = await speaker(["EVALUATION"]);
    await sample(tester, phraseTranscript);
    const gone = await speaker(["TRAINING"], true);
    await sample(gone, phraseTranscript);
    const preview = await as("engineer").post("/api/datasets/preview").send(rule({ valShare: 0.2, testShare: 0.2 }));
    assert.equal(preview.status, 200, preview.text);
    assert.equal(preview.body.folder, `${name}_v1`);
    const byRole = Object.fromEntries((preview.body.roles as { role: Role3; speakers: number; items: number }[]).map((one) => [one.role, one]));
    assert.equal(byRole.VAL.speakers, 1, "a fifth of six speakers, rounded");
    assert.ok(byRole.TEST.speakers >= 1 && byRole.TEST.speakers <= 2, "one seat, and the speaker who only tests whatever the order");
    assert.equal(byRole.TRAIN.speakers + byRole.VAL.speakers + byRole.TEST.speakers, 5);
    const roleOf = new Map((preview.body.speakers as { code: string; role: Role3 | null; reason: string | null }[]).map((one) => [one.code, one]));
    assert.equal(roleOf.get(tester.code)?.role, "TEST", "only an EVALUATION consent: only test");
    assert.equal(roleOf.get(gone.code)?.reason, "NO_CONSENT", "a revoked consent places no one");
    assert.deepEqual(preview.body.leftOut, [{ reason: "NO_CONSENT", items: 1 }]);
    assert.equal(await db.dataset.count({ where: { name } }), 0, "a preview writes nothing");

    const frozen = await as("engineer").post("/api/datasets").send(rule({ valShare: 0.2, testShare: 0.2, note: "thử" }));
    assert.equal(frozen.status, 200, frozen.text);
    assert.equal(frozen.body.items, 9);
    assert.deepEqual(
      frozen.body.speakerRoles.map((one: { code: string; role: Role3 }) => [one.code, one.role]).sort(),
      [...roleOf.values()].filter((one) => one.role).map((one) => [one.code, one.role]).sort(),
    );
    const text = await minio.text(MANIFEST_BUCKET, `${name}_v1/manifest.json`);
    assert.ok(text);
    assert.equal(createHash("sha256").update(text).digest("hex"), frozen.body.manifestSha256);
    const manifest = JSON.parse(text) as { dataset: string; items: { file: string; role: string; textSource: string; kind: string; wake: string; words: unknown[] }[] };
    assert.equal(manifest.dataset, `${name}_v1`);
    const files = manifest.items.map((one) => one.file);
    assert.deepEqual(files, [...files].sort(), "items sorted by file");
    assert.ok(manifest.items.every((one) => one.textSource === "PHRASE" && one.words.length === 1));
    assert.ok(manifest.items.every((one) => one.kind === "WAKE"), "each item names its phrase's kind, so the wake tells its look-alikes apart");
    assert.ok(manifest.items.every((one) => one.wake === `vừng ơi ${run}`), "and its wake word, so a look-alike counts for its own word only");
    const kept = await db.datasetItem.findMany({ where: { dataset: { name, version: 1 } }, select: { kind: true, wakeId: true } });
    assert.ok(kept.length > 0 && kept.every((one) => one.kind === "WAKE" && one.wakeId === phraseId), "the items keep kind and wake word for the counts");
    const listed = await as("engineer").get(`/api/datasets?search=${name}`);
    assert.equal(listed.body.total, 1);
    assert.equal(listed.body.rows[0].folder, `${name}_v1`);
    const items = await as("engineer").get(`/api/datasets/${frozen.body.id}/items?role=TEST`);
    assert.ok(items.body.rows.every((one: { role: string }) => one.role === "TEST"));
  });

  it("labels a sample with its phrase, keeping times only from an alignment to that phrase, and a person's edit as theirs", async () => {
    const one = await speaker(["TRAINING", "EVALUATION"]);
    await sample(one, { ...phraseTranscript, source: "ASR", text: "vừng ơi nhé" }, otherPhraseId);
    await sample(one, { ...phraseTranscript, source: "PERSON", text: "vừng  ơi đây" });
    const preview = await as("engineer").post("/api/datasets/preview").send({ name: `${name}x`, speakerIds: [one.id] });
    assert.equal(preview.status, 200, preview.text);
    const frozen = await as("engineer").post("/api/datasets").send({ name: `${name}x`, speakerIds: [one.id] });
    const items = await as("engineer").get(`/api/datasets/${frozen.body.id}/items`);
    const bySource = Object.fromEntries((items.body.rows as { textSource: string; text: string; timedWords: number }[]).map((row) => [row.textSource, row]));
    assert.equal(bySource.PHRASE.text, `bật đèn ${run}`);
    assert.equal(bySource.PHRASE.timedWords, 0, "Whisper's times belong to Whisper's words");
    assert.equal(bySource.PERSON.text, "vừng ơi đây");
    assert.equal(bySource.PERSON.timedWords, 1);
    await minio.removePrefix(MANIFEST_BUCKET, `${name}x_v1/`);
    await db.dataset.deleteMany({ where: { name: `${name}x` } });
  });

  it("keeps every speaker's role in the next version and places only the new one", async () => {
    const first = await db.dataset.findFirstOrThrow({ where: { name, version: 1 }, include: { items: { select: { speaker: true, role: true } } } });
    const before = new Map(first.items.map((one) => [one.speaker, one.role]));
    const added = await speaker(["TRAINING", "EVALUATION"]);
    await sample(added, phraseTranscript);
    const second = await as("engineer").post("/api/datasets").send(rule({ valShare: 0.2, testShare: 0.2 }));
    assert.equal(second.status, 200, second.text);
    assert.equal(second.body.version, 2);
    for (const one of second.body.speakerRoles as { code: string; role: Role3 }[]) {
      if (before.has(one.code)) {
        assert.equal(one.role, before.get(one.code), `${one.code} keeps its side`);
      }
    }
    assert.ok((second.body.speakerRoles as { code: string }[]).some((one) => one.code === added.code));
  });

  it("flags a dataset for the command model and its own wake words, each turn audited", async () => {
    type Use = { target: string; wakeId: string | null; wake: string | null; on: boolean; items: number; said: number; near: number; by: { id: string } | null };
    const first = await db.dataset.findFirstOrThrow({ where: { name, version: 1 } });
    const put = (body: object, who: Who = "engineer") => as(who).put(`/api/datasets/${first.id}/uses`).send(body);
    const shown = (uses: Use[]) => uses.map((one) => [one.target, one.wake, one.on, one.items, one.said, one.near]);
    const before = (await as("engineer").get(`/api/datasets/${first.id}`)).body.uses as Use[];
    assert.deepEqual(shown(before), [["COMMAND", null, false, 9, 0, 0], ["WAKE", `vừng ơi ${run}`, false, 9, 9, 0]], "the command model, then each wake word it holds");
    const on = await put({ command: true, wakeIds: [phraseId] });
    assert.equal(on.status, 200, on.text);
    assert.ok((on.body.uses as Use[]).every((one) => one.on && one.by?.id === users.engineer.id));
    const stranger = await put({ command: true, wakeIds: [otherPhraseId] });
    assert.deepEqual([stranger.status, stranger.body.message], [400, "VALIDATION_FAILED"], "a word with no recording in the dataset");
    assert.equal((await put({ command: true, wakeIds: [] }, "user")).status, 403);
    const off = await put({ command: false, wakeIds: [phraseId] });
    assert.deepEqual(shown(off.body.uses as Use[]).map((one) => one[2]), [false, true]);
    assert.equal(await db.datasetUse.count({ where: { datasetId: first.id } }), 1);
    const audited = await db.auditLog.findMany({ where: { action: "dataset.use", subjectId: first.id } });
    type Turn = { target: string; wakeId: string | null; on: boolean };
    const turns = (rows: Turn[]) => rows.map((one) => `${one.target} ${one.wakeId} ${one.on}`).sort();
    assert.deepEqual(
      turns(audited.map((one) => one.meta as Turn)),
      turns([{ target: "COMMAND", wakeId: null, on: true }, { target: "WAKE", wakeId: phraseId, on: true }, { target: "COMMAND", wakeId: null, on: false }]),
    );
  });

  it("queues a build only from the dataset, on a live worker able to run it", async () => {
    const dataset = await db.dataset.findFirstOrThrow({ where: { name, version: 2 } });
    assert.equal((await as("engineer").post(`/api/datasets/${dataset.id}/build`)).status, 409, "no live worker has the goal");
    const goal = { goal: "app-split", group: "data", description: "Cut", gpu: false, params: ["DATASET"], dataset: true };
    await db.worker.create({ data: { name: worker, gpu: false, commit: "abc", goals: [goal], beatAt: new Date() } });
    const queued = await as("engineer").post(`/api/datasets/${dataset.id}/build`);
    assert.equal(queued.status, 200, queued.text);
    const job = await db.job.findUniqueOrThrow({ where: { id: queued.body.jobId } });
    assert.deepEqual(job.params, [`DATASET=${name}_v2`]);
    const byHand = await as("engineer").post("/api/jobs").send({ goal: "app-split", params: [`DATASET=${name}_v2`] });
    assert.equal(byHand.status, 409);
    assert.equal(byHand.body.message, "GOAL_NEEDS_DATASET");
    const shown = await as("engineer").get(`/api/datasets/${dataset.id}`);
    assert.equal(shown.body.lastBuild.jobId, job.id);
    assert.equal((await as("user").get(`/api/datasets/${dataset.id}`)).status, 403);
  });

  it("refuses a build once a speaker's consent no longer allows their role", async () => {
    const dataset = await db.dataset.findFirstOrThrow({ where: { name, version: 2 }, include: { items: { where: { role: "TEST" }, take: 1 } } });
    const code = dataset.items[0].speaker;
    const held = await db.speaker.findUniqueOrThrow({ where: { code } });
    await db.consent.updateMany({ where: { speakerId: held.id }, data: { purposes: ["TRAINING"] } });
    const refused = await as("engineer").post(`/api/datasets/${dataset.id}/build`);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.message, "CONSENT_MISSING");
    await db.consent.updateMany({ where: { speakerId: held.id }, data: { purposes: ["TRAINING", "EVALUATION"] } });
  });

  it("withdraws every dataset holding an erased voice and stops its queued build", async () => {
    const dataset = await db.dataset.findFirstOrThrow({ where: { name, version: 2 } });
    const first = await db.dataset.findFirstOrThrow({ where: { name, version: 1 }, include: { items: { take: 1 } } });
    const code = first.items[0].speaker;
    const held = await db.speaker.findUniqueOrThrow({ where: { code } });
    const erased = await as("admin").post(`/api/speakers/${held.id}/erase`);
    assert.equal(erased.status, 200, erased.text);
    assert.equal(erased.body.datasets, 2, "both versions held the voice");
    const after = await db.dataset.findMany({ where: { name } });
    assert.ok(after.every((one) => one.withdrawnAt !== null && one.withdrawnSpeaker === code));
    const queued = await db.job.findMany({ where: { goal: "app-split", params: { has: `DATASET=${name}_v2` } } });
    assert.ok(queued.every((one) => one.status === "CANCELLED" && one.reason === "DATASET_WITHDRAWN"));
    const refused = await as("engineer").post(`/api/datasets/${dataset.id}/build`);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.message, "DATASET_WITHDRAWN");
    const counts = await as("engineer").get("/api/datasets/counts");
    assert.ok(counts.body.WITHDRAWN >= 2);
    assert.equal((await db.datasetItem.count({ where: { datasetId: dataset.id, sampleId: null } })) > 0, true, "items keep what was frozen");
    const flagged = await as("engineer").put(`/api/datasets/${first.id}/uses`).send({ command: true, wakeIds: [] });
    assert.deepEqual([flagged.status, flagged.body.message], [409, "DATASET_WITHDRAWN"], "a withdrawn dataset teaches nothing more");
    const cleared = await as("engineer").put(`/api/datasets/${first.id}/uses`).send({ command: false, wakeIds: [] });
    assert.equal(cleared.status, 200, "and its flags still turn off");
    assert.equal(await db.datasetUse.count({ where: { datasetId: first.id } }), 0);
  });
  it("refuses a split whose test boards all feed learning, and freezes it once a test board stands apart", async () => {
    await db.device.createMany({ data: boards.map((deviceId) => ({ deviceId, status: "ACTIVE" as const, chip: "esp32s3", board: "C" })) });
    const mine: { id: string; code: string }[] = [];
    for (let k = 0; k < 5; k += 1) {
      const one = await speaker(["TRAINING", "EVALUATION"]);
      mine.push(one);
      await sample(one, phraseTranscript, phraseId, boards[0]);
    }
    const body = { name: `${name}_room`, speakerIds: mine.map((one) => one.id), valShare: 0, testShare: 0.2 };
    const seen = await as("engineer").post("/api/datasets/preview").send(body);
    assert.equal(seen.status, 200, seen.text);
    assert.deepEqual([seen.body.testBoards, seen.body.roomSeen], [[boards[0]], true], "one board in both test and train");
    const refused = await as("engineer").post("/api/datasets").send(body);
    assert.deepEqual([refused.status, refused.body.message], [409, "DATASET_ROOM_SEEN"]);

    const tester = (seen.body.speakers as { code: string; role: string | null }[]).find((one) => one.role === "TEST");
    assert.ok(tester);
    await db.sample.updateMany({ where: { speaker: { code: tester.code } }, data: { deviceId: boards[1] } });
    const apart = await as("engineer").post("/api/datasets/preview").send(body);
    assert.deepEqual([apart.body.testBoards, apart.body.roomSeen], [[boards[1]], false]);
    const frozen = await as("engineer").post("/api/datasets").send(body);
    assert.equal(frozen.status, 200, frozen.text);
    const text = await minio.text(MANIFEST_BUCKET, `${name}_room_v1/manifest.json`);
    assert.ok(text);
    const items = (JSON.parse(text) as { items: { speaker: string; room: string | null }[] }).items;
    assert.deepEqual(
      items.map((one) => [one.speaker === tester.code, one.room]).sort(),
      [[false, boards[0]], [false, boards[0]], [false, boards[0]], [false, boards[0]], [true, boards[1]]].sort(),
      "each item names the board that recorded it as its room",
    );
    await minio.removePrefix(MANIFEST_BUCKET, `${name}_room_v1/`);

    type Use = { target: string; roomSeen: boolean | null; testBoards: string[] };
    const join = { goal: `wake-join-${run}`, group: "wake", gpu: false, params: ["APP", "SPLIT_AS", "SET"] };
    const data = { split: "wake/v1", files: [], base: "v1", split_keys: ["train.split"], word: `vừng ơi ${run}`, rooms: { test: [], learning: [] } };
    const chain = { chain: `wake-${run}-join`, group: "wake", description: "Wake", model: `wake-${run}`, params: ["SET"], steps: [{ goal: join.goal, app: true }], data };
    await db.worker.create({ data: { name: `${worker}-join`, gpu: true, commit: "abc", goals: [join], chains: [chain], beatAt: new Date() } });
    const usesOf = async (id: string) => ((await as("engineer").get(`/api/datasets/${id}`)).body.uses as Use[]).map((one) => [one.target, one.roomSeen, one.testBoards]);
    assert.deepEqual(await usesOf(frozen.body.id as string), [["COMMAND", null, []], ["WAKE", false, [boards[1]]]], "alone its test board stands apart; no command join is offered");

    const learner = await speaker(["TRAINING"]);
    await sample(learner, phraseTranscript, phraseId, boards[1]);
    const other = await as("engineer").post("/api/datasets").send({ name: `${name}_room2`, speakerIds: [learner.id], valShare: 0, testShare: 0 });
    assert.equal(other.status, 200, other.text);
    await minio.removePrefix(MANIFEST_BUCKET, `${name}_room2_v1/`);
    assert.equal((await as("engineer").put(`/api/datasets/${other.body.id as string}/uses`).send({ command: false, wakeIds: [phraseId] })).status, 200);
    assert.deepEqual(
      await usesOf(frozen.body.id as string),
      [["COMMAND", null, []], ["WAKE", true, [boards[1]]]],
      "flagged beside a dataset that learns on its test board, the join would leave no test board unseen",
    );
    const offered = ((await as("engineer").get("/api/chains/catalogue")).body as { chain: string; joins: unknown }[]).find((one) => one.chain === chain.chain);
    assert.deepEqual(offered?.joins, { datasets: 1, items: 1, roomSeen: false, testBoards: [] }, "the flagged dataset alone tests on no board");
  });
});
