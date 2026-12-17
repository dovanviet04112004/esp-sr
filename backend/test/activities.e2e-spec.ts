import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { crc32 } from "node:zlib";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { activitySetSchema, type ActivitySetPayload } from "../src/common/generated/activity_set.js";
import type { EntryPayload } from "../src/common/generated/entry.js";
import { CLIP_PAYLOAD_BYTES, JOURNAL_LINES } from "../src/common/generated/journal.js";
import type { RecordPayload } from "../src/common/generated/record.js";
import { CHUNK_HEADER_BYTES, readChunkHeader } from "../src/common/generated/vision.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { lineFault, spokenLine } from "../src/modules/activities/activity-lines.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { CapturesModule } from "../src/modules/captures/captures.module.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";
import { VoicesModule } from "../src/modules/voices/voices.module.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const TOKEN = "f".repeat(64);
// The reasons of quality.schema.json as bits of a picture's checks.
const BIT = { DARK: 1, BRIGHT: 2, BLURRY: 4, NOTHING: 8, SMALL: 16, CUT: 32 } as const;

type Who = "engineer" | "owner" | "other";
interface Job {
  id: string;
  text: string;
  claimId: string;
}

/** A WAV svc_speak would play, whose samples spell the words the stand-in asr service hears in it. */
function wavOf(words: string): Buffer {
  const said = Buffer.from(words);
  const data = Buffer.concat([said, Buffer.alloc(said.length % 2, " ")]);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const plain = (text: string): string => text.toLowerCase().replace(/[,.?!]/gu, "").trim();

describe("journal entries by the kind of work: rules, voice, boards and entries (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  let asr: Server;
  let asrDown = false;
  const run = randomUUID().slice(0, 8);
  const boards = { mine: `sr-act-${run}`, others: `sr-acx-${run}`, deaf: `sr-acd-${run}`, waiting: `sr-acw-${run}` };
  const vision = { farm: `vis-f${run}`, coco: `vis-c${run}` };
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: unknown }[] = [];
  const chunks: { deviceId: string; bytes: Buffer }[] = [];
  const objects = new Map<string, Buffer>();
  let seq = 10;

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
    put: (path: string) => request(app.getHttpServer()).put(path).set("Authorization", `Bearer ${users[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(path).set("Authorization", `Bearer ${users[who].token}`),
    delete: (path: string) => request(app.getHttpServer()).delete(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const container = (token = TOKEN) => ({
    claim: () => request(app.getHttpServer()).post("/api/voices/claim").set("Authorization", `Bearer ${token}`),
    deliver: (job: Job, words: string) =>
      request(app.getHttpServer())
        .put(`/api/voices/${job.id}?claimId=${job.claimId}`)
        .set("Authorization", `Bearer ${token}`)
        .set("Content-Type", "audio/wav")
        .send(wavOf(words)),
    fail: (job: Job, reason: string) =>
      request(app.getHttpServer()).post(`/api/voices/${job.id}/failed`).set("Authorization", `Bearer ${token}`).send({ claimId: job.claimId, reason }),
  });
  const up = (deviceId: string, topic: string, payload: unknown) =>
    mqtt.ingest(`sr/${deviceId}/up/${topic}`, Buffer.from(JSON.stringify(payload)), false);
  const setsTo = (deviceId: string) =>
    sent.filter((one) => one.topic === "activities" && one.deviceId === deviceId).map((one) => one.payload as ActivitySetPayload);
  const speakAll = async (): Promise<string[]> => {
    const lines: string[] = [];
    for (;;) {
      const res = await container().claim();
      if (res.status === 204) {
        return lines;
      }
      const job = res.body as Job;
      assert.equal((await container().deliver(job, job.text)).status, 204);
      lines.push(job.text);
    }
  };
  const record = (entry: Partial<EntryPayload>, change: Partial<RecordPayload["capture"]> = {}, ok: boolean | null = true): RecordPayload => {
    const name = { deviceId: boards.mine, boot: 7, captureSeq: (seq += 1) };
    return {
      capture: {
        ...name,
        mode: "JOURNAL",
        uptimeMs: 40_000 + seq * 1000,
        utcMs: Date.parse("2026-12-17T08:00:00.000Z") + seq * 1000,
        sentBoot: 7,
        sentUptimeMs: 90_000,
        late: false,
        imageBytes: 0,
        sent: false,
        saved: false,
        noteMs: 0,
        noteBytes: 0,
        noteDropped: 0,
        noteSaved: false,
        ...change,
      },
      ...(ok === null
        ? {}
        : {
            detections: { ...name, width: 384, height: 512, detectMs: 1800, boxes: ok ? [{ name: "person", scorePermille: 900, x1: 10, y1: 10, x2: 200, y2: 400 }] : [] },
            quality: { ok, reasons: ok ? [] : ["NOTHING"], brightness: 120, brightPermille: 3, sharpness: 200 },
          }),
      entry: { activityId: "bon_phan", version: 1, startedMs: 30_000, step: 0, attempt: 1, ...entry },
    } as RecordPayload;
  };

  before(async () => {
    asr = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (part: Buffer) => parts.push(part));
      req.on("end", () => {
        const { wav, expected } = JSON.parse(Buffer.concat(parts).toString()) as { wav: string; expected: string };
        const [heard, said] = [plain(Buffer.from(wav, "base64").subarray(44).toString()), plain(expected)];
        res.writeHead(asrDown ? 503 : 200, { "Content-Type": "application/json" });
        const word = { startMs: 0, endMs: 400, word: "x", segment: 0 };
        const transcript = { text: heard, source: "ASR", model: "stand-in", segments: [{ startMs: 0, endMs: 400, text: heard }], words: [word] };
        res.end(JSON.stringify(asrDown ? { message: "LOADING" } : { transcript, heard, said, cer: heard === said ? 0 : 0.5 }));
      });
    });
    await new Promise<void>((resolve) => asr.listen(0, "127.0.0.1", resolve));
    process.env.ASR_URL = `http://127.0.0.1:${(asr.address() as AddressInfo).port}`;
    process.env.VOICE_WORKER_TOKEN = TOKEN;
    delete process.env.MQTT_URL;
    void validateEnv();
    // ConfigModule reads the environment when app.module loads, so it loads after the stand-in's address is in it.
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
    mqtt.sendBytes = async (_topic, deviceId, bytes) => {
      chunks.push({ deviceId, bytes });
    };
    for (const part of [CapturesModule, VoicesModule]) {
      const minio = app.select(part).get(MinioService, { strict: true });
      minio.store = async (bucket, key, bytes) => void objects.set(`${bucket}/${key}`, Buffer.from(bytes));
      minio.remove = async (bucket, keys) => keys.forEach((key) => objects.delete(`${bucket}/${key}`));
      minio.read = async (bucket, key) => {
        const held = objects.get(`${bucket}/${key}`);
        return held ? Readable.from([held]) : null;
      };
    }
    // The kinds of work are one table for the whole system, so a run starts from none of an earlier one's.
    await db.activity.deleteMany();
    await db.journalLine.deleteMany();
    await db.voiceClip.deleteMany();
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { engineer: "ENGINEER", owner: "USER", other: "USER" };
    for (const [who, role] of Object.entries(roles) as [Who, Role][]) {
      const email = `${who}-act-${run}@test.local`;
      const phone = role === "USER" ? `09${String(randomInt(1e8)).padStart(8, "0")}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    const release = (version: string, classes: string[]) => ({
      kind: "VISION" as const,
      chip: "esp32s3",
      board: "C",
      version,
      objectKey: `${version}.bin`,
      sha256: version.padEnd(64, "0"),
      sizeBytes: 1,
      contents: { firmware: null, models: null, vision: { formatVer: 1, name: version, inputSize: 512, scorePermille: 300, topK: 10, classes } },
    });
    await db.release.createMany({ data: [release(vision.farm, ["person", "fruit"]), release(vision.coco, ["person", "cup"])] });
    const guides = ["camera", "voice", "speaker", "activities"];
    await db.device.createMany({
      data: [
        { deviceId: boards.mine, name: `Ruộng ${run}`, status: "ACTIVE", online: true, ownerId: users.owner.id, features: guides, visionVersion: vision.farm },
        { deviceId: boards.others, status: "ACTIVE", online: true, ownerId: users.other.id, features: guides, visionVersion: vision.coco },
        { deviceId: boards.deaf, status: "ACTIVE", online: true, features: ["camera", "voice"], visionVersion: vision.coco },
        { deviceId: boards.waiting, status: "PENDING", online: true, features: guides },
      ],
    });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.device.deleteMany({ where: { deviceId: { in: Object.values(boards) } } });
    await db.release.deleteMany({ where: { version: { in: Object.values(vision) } } });
    await db.activity.deleteMany();
    await db.journalLine.deleteMany();
    await db.voiceClip.deleteMany();
    await db.commandSet.deleteMany({ where: { name: { endsWith: run } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
    asr.close();
  });

  describe("lines as they are spoken", () => {
    it("puts capitals, spaces and marks where Vietnamese writes them, and closes every sentence", () => {
      const cases: [string, string][] = [
        ["  mời  chụp ảnh bao phân ", "Mời chụp ảnh bao phân."],
        ["ảnh tối quá ,mời chụp lại", "Ảnh tối quá, mời chụp lại."],
        ["ảnh đạt rồi.mời nói ghi chú !!", "Ảnh đạt rồi. Mời nói ghi chú!"],
        ["đã bón mấy bao ?", "Đã bón mấy bao?"],
        ["bón phân,", "Bón phân."],
        [", bón phân", "Bón phân."],
        ["ảnh tối".normalize("NFD"), "Ảnh tối."],
      ];
      for (const [typed, spoken] of cases) {
        assert.equal(spokenLine(typed), spoken);
        assert.equal(spokenLine(spoken), spoken, "a line in that form stays as it is");
      }
    });

    it("says which line no voice could read right: digits, symbols, too many syllables, no word at all", () => {
      assert.equal(lineFault("Bón hai bao."), null);
      assert.equal(lineFault("Bón 2 bao."), "LINE_CHARS");
      assert.equal(lineFault("Phân & thuốc."), "LINE_CHARS");
      assert.equal(lineFault("."), "LINE_CHARS");
      assert.equal(lineFault(`${"bón ".repeat(25).trim()}.`), "LINE_LONG");
    });

    it("finds every shared line of the contract already in that form", () => {
      for (const line of Object.values(JOURNAL_LINES)) {
        assert.equal(spokenLine(line), line);
        assert.equal(lineFault(line), null);
      }
    });
  });

  describe("kinds of work", () => {
    const photo = { kind: "PHOTO", objects: ["person"], checks: ["DARK", "BLURRY", "CUT"], skipAfter: 3 };
    const actions = [photo, { kind: "NOTE" }];
    const add = (body: object, who: Who = "engineer") => as(who).post("/api/activities").send(body);

    it("makes one with its key, its actions and lines worded from the contract's templates", async () => {
      await db.detectLabel.upsert({ where: { name: "person" }, create: { name: "person", label: "người", source: "BUILTIN" }, update: {} });
      const res = await add({ name: "Bón phân", phrase: " Bón  phân ", actions });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.body.key, "bon_phan");
      assert.equal(res.body.phrase, "bón phân");
      assert.equal(res.body.open.text, "Bắt đầu ghi bón phân.");
      assert.equal(res.body.actions[0].ask.text, "Mời chụp ảnh người.");
      assert.equal(res.body.actions[0].missing.text, "Chưa thấy người, mời chụp lại.");
      assert.equal(res.body.actions[1].ask.text, "Mời bạn nói ghi chú.");
      assert.equal(res.body.actions[1].missing, null);
      assert.equal(res.body.done.text, "Đã ghi xong bón phân.");
      assert.equal(res.body.open.voice.state, "QUEUED");
    });

    it("keeps a line of one's own in spoken form, and goes back to the template on null", async () => {
      const id = (await as("engineer").get("/api/activities")).body.rows[0].id as string;
      const own = await as("engineer").patch(`/api/activities/${id}`).send({ sayOpen: "vào việc bón phân ,chuẩn bị máy ảnh" });
      assert.equal(own.body.open.text, "Vào việc bón phân, chuẩn bị máy ảnh.");
      const back = await as("engineer").patch(`/api/activities/${id}`).send({ sayOpen: null });
      assert.equal(back.body.sayOpen, null);
      assert.equal(back.body.open.text, "Bắt đầu ghi bón phân.");
      const digits = await as("engineer").patch(`/api/activities/${id}`).send({ actions: [{ ...photo, sayAsk: "chụp 2 ảnh" }] });
      assert.equal(digits.status, 400);
      assert.equal(digits.body.message, "LINE_CHARS");
      assert.deepEqual(digits.body.fields, ["actions.0.sayAsk"]);
    });

    it("refuses a name or a phrase another has, a word of a running entry, and an object no board can find", async () => {
      const refusals: [object, number, string][] = [
        [{ name: "Bon phan", phrase: "rải phân", actions }, 409, "ACTIVITY_NAME_TAKEN"],
        [{ name: "Rải phân", phrase: "bón phân", actions }, 409, "ACTIVITY_PHRASE_TAKEN"],
        [{ name: "Việc chụp", phrase: "việc chụp", actions }, 409, "ACTIVITY_NAME_TAKEN"],
        [{ name: "Đào mương", phrase: "đào mương", actions: [{ ...photo, objects: ["dragon"] }] }, 400, "ACTIVITY_OBJECT_UNKNOWN"],
        [{ name: "Bón lần hai", phrase: "bón lần 2", actions }, 400, "VALIDATION_FAILED"],
        [{ name: "Không làm gì", phrase: "không làm gì", actions: [] }, 400, "VALIDATION_FAILED"],
        [{ name: "Vẽ", phrase: "vẽ", actions: [{ kind: "DRAW" }] }, 400, "VALIDATION_FAILED"],
      ];
      for (const [body, status, code] of refusals) {
        const res = await add(body);
        assert.equal(res.status, status, res.text);
        assert.equal(res.body.message, code);
      }
    });

    it("shows the objects boards find, with the boards whose model lacks one", async () => {
      const res = await as("engineer").get("/api/activities/objects");
      const byName = new Map((res.body.rows as { name: string; missing: number; missingOn: string[] }[]).map((one) => [one.name, one]));
      assert.equal(byName.get("person")?.missing, 0);
      assert.equal(byName.get("fruit")?.missing, 2, "the two boards of the other image");
      assert.ok(byName.get("cup")?.missingOn.includes(`Ruộng ${run}`));
    });

    it("is staff's to change, while anybody signed in reads the names to assign by", async () => {
      assert.equal((await as("owner").get("/api/activities")).status, 403);
      assert.equal((await add({ name: "Của tôi", phrase: "của tôi", actions }, "owner")).status, 403);
      const options = await as("owner").get("/api/activities/options");
      assert.deepEqual(options.body.rows.map((one: { key: string }) => one.key), ["bon_phan"]);
      assert.deepEqual(options.body.rows[0].objects, ["person"]);
    });
  });

  describe("the voice", () => {
    it("opens to the container's token alone", async () => {
      assert.equal((await container("a".repeat(64)).claim()).status, 401);
      const person = await as("engineer").post("/api/voices/claim");
      assert.equal(person.status, 401, "a person's session is not the container's token");
    });

    it("keeps a clip only when the asr service hears every word, and waits while that service is away", async () => {
      const job = (await container().claim()).body as Job;
      const wrong = await container().deliver(job, "ảnh tốt quá");
      assert.equal(wrong.status, 422);
      assert.equal(wrong.body.message, "VOICE_MISHEARD");
      asrDown = true;
      const away = await container().deliver(job, job.text);
      asrDown = false;
      assert.equal(away.status, 503);
      assert.equal((await db.voiceClip.findUniqueOrThrow({ where: { id: job.id } })).attempts, 0, "nothing counted against the line");
      const stranger = await container().deliver({ ...job, claimId: randomUUID() }, job.text);
      assert.equal(stranger.body.message, "VOICE_CLAIM_STALE");
      assert.equal((await container().deliver(job, job.text)).status, 204);
      assert.equal((await container().deliver(job, job.text)).status, 409, "a claim is spent once");
      const row = await db.voiceClip.findUniqueOrThrow({ where: { id: job.id } });
      assert.equal(row.state, "READY");
      assert.ok(objects.has(`voices/${row.sha256}.wav`));
    });

    it("refuses a file no board plays", async () => {
      const job = (await container().claim()).body as Job;
      const res = await request(app.getHttpServer())
        .put(`/api/voices/${job.id}?claimId=${job.claimId}`)
        .set("Authorization", `Bearer ${TOKEN}`)
        .set("Content-Type", "audio/wav")
        .send(Buffer.from("not a wav"));
      assert.equal(res.body.message, "VOICE_CLIP_INVALID");
      assert.equal((await container().fail(job, "thử")).status, 204);
    });

    it("gives a line up after three failed claims, and shows why until somebody rewords it", async () => {
      const id = (await as("engineer").get("/api/activities")).body.rows[0].id as string;
      await as("engineer").patch(`/api/activities/${id}`).send({ sayDone: "câu này không đọc nổi" });
      for (let left = 3; left > 0; ) {
        const job = (await container().claim()).body as Job;
        if (job.text.startsWith("Câu này")) {
          assert.equal((await container().fail(job, "nghe ra: câu này")).status, 204);
          left -= 1;
        } else {
          assert.equal((await container().deliver(job, job.text)).status, 204);
        }
      }
      const view = await as("engineer").get(`/api/activities/${id}`);
      assert.equal(view.body.done.voice.state, "FAILED");
      assert.equal(view.body.done.voice.error, "nghe ra: câu này");
      await as("engineer").patch(`/api/activities/${id}`).send({ sayDone: null });
      await speakAll();
      const mended = await as("engineer").get(`/api/activities/${id}`);
      assert.equal(mended.body.done.voice.state, "READY");
      assert.equal(await db.voiceClip.count({ where: { state: "FAILED" } }), 0, "the line nobody wants went with its row");
      assert.equal((await as("owner").post(`/api/voices/${mended.body.done.voice.id as string}/again`)).status, 403);
      const heard = await request(app.getHttpServer()).get(`/api${mended.body.done.voice.link as string}`);
      assert.equal(heard.status, 200);
      assert.equal((await request(app.getHttpServer()).get(`/api${(mended.body.done.voice.link as string).replace("sig=", "sig=x")}`)).status, 404);
    });
  });

  describe("reading a line anew", () => {
    it("asks for takes no earlier round had, and keeps the old clip playing until the new one is in", async () => {
      const [row] = (await as("engineer").get("/api/activities/lines")).body.rows as { text: string; voice: { id: string; link: string } }[];
      const held = await db.voiceClip.findUniqueOrThrow({ where: { id: row.voice.id } });
      const asked = await as("engineer").post(`/api/voices/${held.id}/again`);
      assert.equal(asked.status, 200, asked.text);
      assert.equal(asked.body.state, "QUEUED");
      assert.ok(asked.body.link, "the old clip can still be heard");
      const job = (await container().claim()).body as Job & { round: number };
      assert.equal(job.text, row.text);
      assert.equal(job.round, 1);
      assert.equal((await container().deliver(job, `${job.text} `)).status, 204);
      const now = await db.voiceClip.findUniqueOrThrow({ where: { id: held.id } });
      assert.equal(now.state, "READY");
      assert.equal(objects.has(`voices/${held.sha256}.wav`), now.sha256 === held.sha256, "the replaced file is gone from the store");
    });

    it("words one line from the voice page, and takes the words away again", async () => {
      const { id } = (await as("engineer").get("/api/activities")).body.rows[0] as { id: string };
      const own = await as("engineer").put(`/api/activities/${id}/line`).send({ slot: "ASK", action: 0, text: "mời chụp rõ mặt" });
      assert.equal(own.body.actions[0].ask.text, "Mời chụp rõ mặt.");
      const back = await as("engineer").put(`/api/activities/${id}/line`).send({ slot: "ASK", action: 0, text: null });
      assert.equal(back.body.actions[0].ask.text, "Mời chụp ảnh người.");
      assert.equal((await as("engineer").put(`/api/activities/${id}/line`).send({ slot: "ASK", action: 2, text: "x" })).status, 400);
      await speakAll();
    });
  });

  describe("sending", () => {
    const photo = { kind: "PHOTO", objects: ["person"], checks: ["DARK"] };
    const send = (deviceIds: string[]) => as("engineer").post("/api/activities/send").send({ deviceIds });

    it("sends a set the contract accepts, with the clips made, and skips a board that cannot guide", async () => {
      const res = await send([boards.mine, boards.deaf, boards.waiting]);
      assert.deepEqual(res.body.sent, [boards.mine]);
      assert.deepEqual(res.body.skipped, [{ deviceId: boards.deaf, reason: "FEATURE_MISSING" }]);
      const [set] = setsTo(boards.mine);
      assert.equal(activitySetSchema.safeParse(set).success, true);
      assert.deepEqual(set.names, ["person"]);
      const [one] = set.activities;
      assert.equal(one.id, "bon_phan");
      assert.deepEqual(one.actions.map((action) => action.kind), ["PHOTO", "NOTE"]);
      assert.equal(one.actions[0].checks, BIT.DARK | BIT.BLURRY | BIT.CUT | BIT.NOTHING);
      assert.equal(one.actions[0].skipAfter, 3);
      assert.equal(one.actions[1].checks, 0);
      assert.match(one.openClip ?? "", /^[0-9a-f]{8}$/);
      assert.match(set.lines.good ?? "", /^[0-9a-f]{8}$/);
      await up(boards.mine, "heartbeat", {
        deviceId: boards.mine,
        fw: "0.1.23",
        uptimeS: 60,
        heapInternalFree: 1,
        heapInternalMin: 1,
        dmaOverflows: 0,
        framesDropped: 0,
        cleanDropped: 0,
        eventsDropped: 0,
        clips: { held: 3, wanted: 14 },
      });
      const page = await as("owner").get(`/api/devices/${boards.mine}/activities`);
      assert.deepEqual(page.body.clips, { held: 3, wanted: 14 });
      assert.deepEqual(page.body.rows, [{ key: "bon_phan", name: "Bón phân", phrase: "bón phân", actions: ["PHOTO", "NOTE"] }]);
      assert.equal(page.body.behind, false);
      assert.equal((await as("other").get(`/api/devices/${boards.mine}/activities`)).status, 404);
    });

    it("judges no box where no object is asked for", async () => {
      const id = (await as("engineer").get("/api/activities")).body.rows[0].id as string;
      await as("engineer").patch(`/api/activities/${id}`).send({ actions: [{ kind: "PHOTO", checks: ["DARK", "SMALL", "CUT"] }] });
      await send([boards.mine]);
      const set = setsTo(boards.mine).at(-1) as ActivitySetPayload;
      assert.equal(set.activities[0].actions[0].checks, BIT.DARK);
      assert.equal(set.activities[0].actions[0].skipAfter, undefined, "never skipped unless somebody allows it");
      assert.equal(set.activities[0].actions[0].missingClip, undefined);
      assert.ok(set.version > setsTo(boards.mine)[0].version);
    });

    it("leaves out a board whose commands use a phrase of the set, naming it", async () => {
      const commands = await db.commandSet.create({
        data: { name: `trùng ${run}`, items: { create: [{ position: 0, commandId: "phan", text: "Bón phân" }] } },
      });
      await db.device.update({ where: { deviceId: boards.others }, data: { commandSetId: commands.id } });
      const res = await send([boards.others]);
      assert.deepEqual(res.body, { sent: [], skipped: [{ deviceId: boards.others, reason: "ACTIVITIES_CLASH:bon_phan" }] });
      const row = (await as("engineer").get("/api/activities/boards")).body.rows.find((one: { deviceId: string }) => one.deviceId === boards.others);
      assert.equal(row.clash, "ACTIVITIES_CLASH:bon_phan");
      assert.equal(row.behind, true);
      await db.device.update({ where: { deviceId: boards.others }, data: { commandSetId: null } });
    });

    it("shows a board's refusal until the next send", async () => {
      await up(boards.mine, "event", { deviceId: boards.mine, seq: 3, kind: "ERROR", code: "ACTIVITIES_INVALID", commandId: "bon_phan" });
      const refused = await as("engineer").get(`/api/devices/${boards.mine}/activities`);
      assert.equal(refused.body.refusal, "ACTIVITIES_INVALID:bon_phan");
      assert.equal((await as("owner").get(`/api/devices/${boards.mine}/activities`)).body.refusal, null);
      await send([boards.mine]);
      assert.equal((await as("engineer").get(`/api/devices/${boards.mine}/activities`)).body.refusal, null);
    });

    it("sends the set again by itself once its last clip is made, only where the rules have not changed since", async () => {
      const id = (await as("engineer").get("/api/activities")).body.rows[0].id as string;
      await send([boards.others]);
      const stale = setsTo(boards.others).length;
      await as("engineer")
        .patch(`/api/activities/${id}`)
        .send({ actions: [{ ...photo, skipAfter: 0 }, { kind: "NOTE" }], sayOpen: "vào việc bón phân" });
      await send([boards.mine]);
      const bare = setsTo(boards.mine).at(-1) as ActivitySetPayload;
      assert.equal(bare.activities[0].openClip, undefined, "nobody has spoken the new line yet");
      const before = setsTo(boards.mine).length;
      assert.ok((await speakAll()).includes("Vào việc bón phân."));
      // The set goes out behind the container's back, after the answer to its last clip.
      for (let left = 40; left > 0 && setsTo(boards.mine).length === before; left -= 1) {
        await sleep(50);
      }
      assert.equal(setsTo(boards.mine).length, before + 1, "once, when the last line was done");
      assert.match((setsTo(boards.mine).at(-1) as ActivitySetPayload).activities[0].openClip ?? "", /^[0-9a-f]{8}$/);
      assert.equal(setsTo(boards.others).length, stale, "a board on older rules waits for a person");
    });

    it("begins an activity from the web on the owner's own board alone", async () => {
      const res = await as("owner").post(`/api/devices/${boards.mine}/activities/start`).send({ key: "bon_phan" });
      assert.equal(res.status, 202, res.text);
      assert.deepEqual(sent.at(-1), { topic: "cmd", deviceId: boards.mine, payload: { op: "START_ACTIVITY", activityId: "bon_phan" } });
      assert.equal((await as("other").post(`/api/devices/${boards.mine}/activities/start`).send({ key: "bon_phan" })).status, 404);
      assert.equal((await as("engineer").post(`/api/devices/${boards.deaf}/activities/start`).send({ key: "bon_phan" })).body.message, "FEATURE_MISSING");
    });
  });

  describe("clips for boards", () => {
    const ask = async (deviceId: string, clip: string, index = 0) => {
      const before = chunks.length;
      await up(deviceId, "clip_ask", { deviceId, clip, index });
      return chunks.slice(before);
    };

    it("answers one chunk of a clip the board's own set names", async () => {
      const set = setsTo(boards.mine).at(-1) as ActivitySetPayload;
      const clip = set.activities[0].openClip ?? "";
      const [answer] = await ask(boards.mine, clip);
      const header = readChunkHeader(answer.bytes);
      const data = answer.bytes.subarray(CHUNK_HEADER_BYTES);
      const file = wavOf("Vào việc bón phân.");
      assert.equal(header?.seq, parseInt(clip, 16));
      assert.equal(header?.count, Math.ceil(file.length / CLIP_PAYLOAD_BYTES));
      assert.equal(header?.total_bytes, file.length);
      assert.equal(header?.crc32, crc32(data));
      assert.deepEqual(data, file.subarray(0, CLIP_PAYLOAD_BYTES));
    });

    it("answers with nothing for a clip of another's set, and not at all to a board nobody took in", async () => {
      const clip = (setsTo(boards.mine).at(-1) as ActivitySetPayload).activities[0].openClip ?? "";
      const [other] = await ask(boards.others, clip);
      assert.equal(readChunkHeader(other.bytes)?.count, 0);
      assert.equal(readChunkHeader(other.bytes)?.total_bytes, 0);
      assert.deepEqual(await ask(boards.waiting, clip), []);
    });
  });

  describe("entries", () => {
    const entries = async (who: Who = "owner", query = "") => (await as(who).get(`/api/journal${query}`)).body;
    let version = 0;

    it("gathers a board's captures into one entry, whatever order they come in, with the rules of its set", async () => {
      version = (setsTo(boards.mine).at(-1) as ActivitySetPayload).version;
      const [short, good] = [record({ version, attempt: 1 }, {}, false), record({ version, attempt: 2 })];
      const note = record({ version, step: 1 }, { noteMs: 2400, noteBytes: 76_844, noteSaved: true }, null);
      const closing = record({ version, step: 2, end: "DONE" }, {}, null);
      for (const one of [closing, note, good, short]) {
        await up(boards.mine, "record", one);
      }
      const page = await entries();
      assert.equal(page.total, 1);
      const [entry] = page.rows;
      assert.equal(entry.name, "Bón phân");
      assert.equal(entry.state, "DONE", "the records that came after the closing one did not open it again");
      assert.equal(entry.guided, true);
      assert.equal(entry.captures.length, 3, "the closing record made no capture");
      assert.deepEqual(entry.actions.map(({ kind, ok, tries }: { kind: string; ok: boolean; tries: number }) => ({ kind, ok, tries })), [
        { kind: "PHOTO", ok: true, tries: 2 },
        { kind: "NOTE", ok: true, tries: 1 },
      ]);
      assert.equal(entry.actions[0].captureId, entry.captures[1].id);
      assert.equal(entry.startedAt, entry.captures[0].listedAt);
      const acks = sent.filter((one) => one.topic === "ack").map((one) => (one.payload as { captureSeq: number }).captureSeq);
      for (const one of [closing, good, short]) {
        assert.ok(acks.includes(one.capture.captureSeq), "every record whose parts are in is acked");
      }
      const counts = await as("owner").get("/api/captures/counts");
      assert.deepEqual(counts.body.waiting.map((one: { count: number }) => one.count), [1], "the note's sound alone is still on its way");
    });

    it("tells nobody to take a guided picture again: the board already said so", async () => {
      const notices = await db.notification.count({ where: { userId: users.owner.id, kind: "CAPTURE_RETAKE" } });
      assert.equal(notices, 0);
    });

    it("acks a closing record sent again and keeps the entry as it was", async () => {
      const closing = record({ version, startedMs: 35_000, step: 0, end: "STOPPED" }, {}, null);
      const shot = record({ version, startedMs: 35_000 }, {}, false);
      await up(boards.mine, "record", shot);
      await up(boards.mine, "record", closing);
      await up(boards.mine, "record", closing);
      const stopped = (await entries("owner", "?state=STOPPED")).rows;
      assert.equal(stopped.length, 1);
      assert.deepEqual(stopped[0].actions.map((one: { ok: boolean }) => one.ok), [false, false]);
    });

    it("is its owner's: another account sees none of it, staff see all", async () => {
      const [entry] = (await entries()).rows;
      assert.equal((await entries("other")).total, 0);
      assert.equal((await as("other").get(`/api/journal/${entry.id as string}`)).status, 404);
      assert.equal((await as("engineer").get(`/api/journal/${entry.id as string}`)).status, 200);
    });

    it("finds entries by kind of work, words of the note and board, and counts each choice", async () => {
      const [entry] = (await entries("owner", "?state=DONE")).rows;
      await db.capture.update({ where: { id: entry.captures[1].id }, data: { noteText: "thửa ruộng phía đông" } });
      for (const term of ["bon phan", "phia dong", `ruong ${run}`]) {
        assert.ok((await entries("owner", `?search=${encodeURIComponent(term)}`)).total >= 1, term);
      }
      assert.equal((await entries("owner", "?search=khong-co")).total, 0);
      const counts = (await as("owner").get("/api/journal/counts")).body;
      assert.equal(counts.states.DONE, 1);
      assert.equal(counts.states.STOPPED, 1);
      assert.deepEqual(counts.activities, [{ key: "bon_phan", name: "Bón phân", count: 2 }]);
    });

    it("lets a person put loose captures under a kind of work and take them out, never a guided one", async () => {
      const loose = [record({}), record({}, {}, false)].map(({ entry: _entry, ...rest }) => rest);
      for (const one of loose) {
        await up(boards.mine, "record", one);
      }
      const free = (await as("owner").get("/api/captures?entry=NONE")).body.rows as { id: string; entry: null }[];
      assert.equal(free.length, 2);
      const guided = (await entries("owner", "?state=DONE")).rows[0].captures[0].id as string;
      const activityId = (await as("owner").get("/api/activities/options")).body.rows[0].id as string;
      const assign = (who: Who) => as(who).post("/api/journal/assign").send({ captureIds: [...free.map((one) => one.id), guided], activityId });
      assert.equal((await assign("other")).body.captures, 0);
      const res = await assign("owner");
      assert.equal(res.body.entryIds.length, 1);
      assert.equal(res.body.captures, 2);
      assert.equal(res.body.skipped, 1);
      const made = (await as("owner").get(`/api/journal/${res.body.entryIds[0] as string}`)).body;
      assert.equal(made.guided, false);
      assert.equal(made.actions[0].ok, true, "the picture with a person answers the action that asks for one");
      assert.equal(made.actions[1].ok, false, "nobody spoke a note");
      assert.equal((await as("owner").get("/api/captures?entry=NONE")).body.total, 0);
      const out = await as("owner").post("/api/journal/unassign").send({ captureIds: [...free.map((one) => one.id), guided] });
      assert.deepEqual(out.body, { captures: 2, skipped: 1 });
      assert.equal((await as("owner").get(`/api/journal/${res.body.entryIds[0] as string}`)).status, 404, "an entry left empty is gone");
    });

    it("keeps the name and the rules of its own time when the kind of work is deleted", async () => {
      const { id } = (await as("engineer").get("/api/activities")).body.rows[0] as { id: string };
      assert.equal((await as("engineer").delete(`/api/activities/${id}`)).status, 204);
      const [entry] = (await entries("owner", "?state=DONE")).rows;
      assert.equal(entry.activityId, null);
      assert.equal(entry.name, "Bón phân");
      assert.equal(entry.actions.length, 2);
      assert.ok((await as("engineer").get("/api/activities")).body.behind >= 1, "boards still hold the set without it");
    });
  });
});
