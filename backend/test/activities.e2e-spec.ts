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
import type { Viewer } from "../src/common/decorators/viewer.decorator.js";
import { activitySetSchema, type ActivitySetPayload } from "../src/common/generated/activity_set.js";
import type { CommandSetPayload } from "../src/common/generated/command_set.js";
import type { EntryPayload } from "../src/common/generated/entry.js";
import { CLIP_PAYLOAD_BYTES, JOURNAL_LINES, JOURNAL_OTHER_KEY } from "../src/common/generated/journal.js";
import type { RecordPayload } from "../src/common/generated/record.js";
import { CHUNK_HEADER_BYTES, readChunkHeader } from "../src/common/generated/vision.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { lineFault, spokenLine } from "../src/modules/activities/activity-lines.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { CapturesModule } from "../src/modules/captures/captures.module.js";
import { CapturesService } from "../src/modules/captures/captures.service.js";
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
const northern = (text: string): string => plain(text).replace(/\btr/gu, "ch");

describe("journal entries by the kind of work: rules, voice, boards and entries (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  let asr: Server;
  let asrDown = false;
  // The set of kinds of work the boards here use, and one of commands.
  let setId = "";
  let homeId = "";
  const run = randomUUID().slice(0, 8);
  const boards = { mine: `sr-act-${run}`, others: `sr-acx-${run}`, deaf: `sr-acd-${run}`, waiting: `sr-acw-${run}` };
  const vision = { farm: `vis-f${run}`, coco: `vis-c${run}`, bare: `vis-b${run}`, tool: `vis-t${run}` };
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
  const labels = new Map<string, string>();
  const labelOf = (name: string): string => labels.get(name) ?? name;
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
        const alike = northern(heard) === northern(said) ? ["north"] : [];
        res.end(JSON.stringify(asrDown ? { message: "LOADING" } : { transcript, heard, said, cer: heard === said ? 0 : 0.5, alike }));
      });
    });
    await new Promise<void>((resolve) => asr.listen(0, "127.0.0.1", resolve));
    process.env.ASR_URL = `http://127.0.0.1:${(asr.address() as AddressInfo).port}`;
    process.env.VOICE_WORKER_TOKEN = TOKEN;
    process.env.BOARD_API_URL = "http://192.0.2.10:8080/api";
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
    for (const row of await db.detectLabel.findMany()) {
      labels.set(row.name, row.label);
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
    await db.release.createMany({
      data: [release(vision.farm, ["person", "fruit"]), release(vision.coco, ["person", "cup"]), release(vision.bare, ["cup"]), release(vision.tool, ["tool"])],
    });
    const guides = ["camera", "voice", "speaker", "activities"];
    await db.device.createMany({
      data: [
        { deviceId: boards.mine, name: `Máy số 2 ${run}`, status: "ACTIVE", online: true, ownerId: users.owner.id, features: guides, visionVersion: vision.farm },
        { deviceId: boards.others, status: "ACTIVE", online: true, ownerId: users.other.id, features: guides, visionVersion: vision.coco, chip: "esp32s3", board: "C" },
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
    await db.phrase.deleteMany({ where: { createdById: { in: ids } } });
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

    it("goes into a set of kinds of work, which never holds commands too", async () => {
      const made = await as("engineer").post("/api/command-sets").send({ name: `việc ${run}`, kind: "ACTIVITIES", activityIds: [] });
      assert.equal(made.body.message, "VALIDATION_FAILED", "a set that holds nothing would leave a board hearing nothing");
      const seed = await db.activity.create({ data: { key: `khac_${run}`, name: `Khác ${run}`, phrase: `việc khác ${run}`, actions: { create: [{ position: 0, kind: "NOTE", objects: [], checks: [] }] } } });
      const set = await as("engineer").post("/api/command-sets").send({ name: `việc ${run}`, kind: "ACTIVITIES", activityIds: [seed.id] });
      assert.equal(set.status, 200, set.text);
      setId = set.body.id as string;
      const lights = [{ id: "bat_den", text: "bật đèn", reply: "đã bật đèn ngoài sân" }];
      const mixed = await as("engineer").patch(`/api/command-sets/${setId}`).send({ activityIds: [seed.id], commands: lights });
      assert.equal(mixed.body.message, "SET_MIXED");
      const home = await as("engineer").post("/api/command-sets").send({ name: `nhà ${run}`, commands: lights });
      assert.equal(home.body.kind, "COMMANDS");
      assert.equal(home.body.commands[0].reply.text, "Đã bật đèn ngoài sân.");
      homeId = home.body.id as string;
      const wrong = await add({ name: "Nhầm chỗ", phrase: "nhầm chỗ", actions, setIds: [homeId] });
      assert.equal(wrong.body.message, "SET_MIXED");
    });

    it("makes one with its key, its actions and lines worded from the contract's templates", async () => {
      await db.detectLabel.upsert({ where: { name: "person" }, create: { name: "person", label: "người", source: "BUILTIN" }, update: {} });
      const res = await add({ name: "Bón phân", phrase: " Bón  phân ", actions, setIds: [setId] });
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
      assert.deepEqual(res.body.sets, [{ id: setId, name: `việc ${run}` }]);
      await db.activity.delete({ where: { key: `khac_${run}` } });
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
      assert.ok(byName.get("cup")?.missingOn.includes(`Máy số 2 ${run}`));
      assert.equal(byName.get("tool")?.missing, 3, "a class of a released image no board runs yet");
      assert.equal(byName.get("unicorn"), undefined, "no image knows it (negative control)");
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
      assert.equal(wrong.body.heard, "ảnh tốt quá", "the container tells who rewords the line");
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

    it("keeps a line written down as other words the voice says alike", async () => {
      const { id } = (await as("engineer").get("/api/activities")).body.rows[0] as { id: string };
      await as("engineer").put(`/api/activities/${id}/line`).send({ slot: "ASK", action: 0, text: "mời chụp cái chai" });
      const job = (await container().claim()).body as Job;
      assert.equal(job.text, "Mời chụp cái chai.");
      assert.equal((await container().deliver(job, "mời chụp cái trái")).status, 422);
      assert.equal((await container().deliver(job, "mời chụp cái trai")).status, 204);
      await as("engineer").put(`/api/activities/${id}/line`).send({ slot: "ASK", action: 0, text: null });
      await speakAll();
    });
  });

  describe("sending", () => {
    const photo = { kind: "PHOTO", objects: ["person"], checks: ["DARK"] };
    const send = (deviceIds: string[], id = setId) => as("engineer").post(`/api/command-sets/${id}/send`).send({ deviceIds });
    const commandsTo = (deviceId: string) =>
      sent.filter((one) => one.topic === "commands" && one.deviceId === deviceId).map((one) => (one.payload as CommandSetPayload).commands);

    it("sends kinds of work alone, the contract's way, with the clips made, and skips a board that cannot guide", async () => {
      const res = await send([boards.mine, boards.deaf, boards.waiting]);
      assert.deepEqual(res.body, { sent: [boards.mine], waiting: [], skipped: [{ deviceId: boards.deaf, reason: "FEATURE_MISSING" }] });
      assert.deepEqual(commandsTo(boards.mine), [], "the set of work alone decides what the board listens for");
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
      const state = { before: (await as("owner").get(`/api/devices/${boards.mine}`)).body.setState as string };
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
        activitiesVersion: set.version,
        clips: { held: 3, wanted: 14 },
      });
      const page = await as("owner").get(`/api/devices/${boards.mine}/activities`);
      assert.deepEqual(page.body.clips, { held: 3, wanted: 14 });
      assert.deepEqual(page.body.rows, [{ key: "bon_phan", name: "Bón phân", phrase: "bón phân", actions: ["PHOTO", "NOTE"] }]);
      assert.equal(state.before, "SENT", "until the board says it holds the set");
      assert.equal((await as("owner").get(`/api/devices/${boards.mine}`)).body.setState, "RUNNING");
      assert.equal((await as("other").get(`/api/devices/${boards.mine}/activities`)).status, 404);
    });

    it("puts one thing in place of the other: commands clear the kinds of work, and the other way round", async () => {
      await send([boards.mine], homeId);
      const [light] = commandsTo(boards.mine).at(-1) ?? [];
      assert.equal(light.text, "bật đèn");
      assert.match(light.clip ?? "", /^[0-9a-f]{8}$/, "its reply is spoken too");
      assert.deepEqual((setsTo(boards.mine).at(-1) as ActivitySetPayload).activities, []);
      const before = setsTo(boards.mine).length;
      await send([boards.mine], homeId);
      assert.equal(setsTo(boards.mine).length, before, "a board with no work left is not told so again");
      assert.equal((await as("owner").get(`/api/devices/${boards.mine}`)).body.setState, "SENT", "it has not yet said it let the work go");
      const commands = commandsTo(boards.mine).length;
      await send([boards.mine]);
      assert.equal(commandsTo(boards.mine).length, commands, "its commands stay where they are, unheard");
      assert.equal((setsTo(boards.mine).at(-1) as ActivitySetPayload).activities.length, 1);
    });

    it("refuses a vision image that knows none of a picture's objects of the set a board runs", async () => {
      await db.device.update({ where: { deviceId: boards.mine }, data: { chip: "esp32s3", board: "C" } });
      try {
        const res = await as("engineer").get(`/api/rollouts/${boards.mine}/releases?kind=VISION`);
        assert.equal(res.status, 200, res.text);
        const refusals = new Map((res.body.rows as { version: string; refusal: string | null }[]).map((one) => [one.version, one.refusal]));
        assert.equal(refusals.get(vision.bare), "RELEASE_LACKS_OBJECTS", "a model with no person, for a picture asking a person");
        assert.notEqual(refusals.get(vision.coco), "RELEASE_LACKS_OBJECTS", "a model that knows a person goes (negative control)");
      } finally {
        await db.device.update({ where: { deviceId: boards.mine }, data: { chip: null, board: null } });
      }
    });

    it("says before a send what each board lacks, and which release would know every object", async () => {
      const fruit = await as("engineer").post("/api/activities").send({
        name: "Thu hoạch",
        phrase: "thu hoạch",
        actions: [{ kind: "PHOTO", objects: ["fruit"], checks: [] }],
        setIds: [setId],
      });
      assert.equal(fruit.status, 200, fruit.text);
      const res = await as("engineer").post(`/api/command-sets/${setId}/check`).send({ deviceIds: [boards.mine, boards.others, boards.deaf] });
      assert.ok(res.body.waiting > 0, "its new lines have no clip yet");
      assert.deepEqual([res.body.failed, res.body.voiceOn], [[], true]);
      const rows = new Map((res.body.rows as { deviceId: string }[]).map((one) => [one.deviceId, one as Record<string, unknown>]));
      assert.deepEqual(rows.get(boards.mine)?.unknown, []);
      assert.equal(rows.get(boards.mine)?.release, null);
      assert.deepEqual(rows.get(boards.others)?.unknown, [{ name: "fruit", label: labelOf("fruit"), activities: ["Thu hoạch"] }]);
      assert.equal((rows.get(boards.others)?.release as { version: string }).version, vision.farm);
      assert.equal(rows.get(boards.deaf)?.ready, false);
      assert.deepEqual(rows.get(boards.mine)?.emptied, [], "its model knows every object asked (negative control)");
      assert.deepEqual(rows.get(boards.others)?.emptied, ["Thu hoạch"], "a picture of fruit alone, and the model knows no fruit");
      const refused = await send([boards.others]);
      assert.deepEqual(refused.body.skipped, [{ deviceId: boards.others, reason: "SET_LACKS_OBJECTS" }], "never sent to run a picture empty");
      assert.deepEqual(refused.body.sent, []);
      await as("engineer").delete(`/api/activities/${fruit.body.id as string}`);
    });

    it("judges no box where no object is asked for", async () => {
      const id = (await as("engineer").get("/api/activities")).body.rows[0].id as string;
      await as("engineer").patch(`/api/activities/${id}`).send({ actions: [{ kind: "PHOTO", checks: ["DARK", "SMALL", "CUT"] }] });
      const edited = (await as("engineer").get(`/api/command-sets/${setId}`)).body;
      assert.equal(edited.behindCount, 1, "an edited work leaves its boards behind");
      assert.deepEqual(edited.devices.map((one: { deviceId: string; state: string }) => [one.deviceId, one.state]), [[boards.mine, "BEHIND"]]);
      await speakAll();
      await send([boards.mine]);
      const set = setsTo(boards.mine).at(-1) as ActivitySetPayload;
      assert.equal(set.activities[0].actions[0].checks, BIT.DARK);
      assert.equal(set.activities[0].actions[0].skipAfter, undefined, "never skipped unless somebody allows it");
      assert.equal(set.activities[0].actions[0].missingClip, undefined);
      assert.ok(set.version > setsTo(boards.mine)[0].version);
    });

    it("teaches what it listens for: the phrases of a set are there to record, with the words said within a work", async () => {
      const choices = (await as("engineer").get("/api/phrases/choices")).body.sets as { id: string; kind: string; phrases: { id: string; text: string }[] }[];
      const [work, home] = [setId, homeId].map((id) => choices.find((one) => one.id === id));
      for (const text of ["bón phân", "chụp lại", "bỏ qua", "dừng lại"]) {
        assert.ok(work?.phrases.some((one) => one.text === text), text);
      }
      assert.deepEqual([work?.kind, home?.kind], ["ACTIVITIES", "COMMANDS"]);
      assert.ok(home?.phrases.some((one) => one.text === "bật đèn") && !home.phrases.some((one) => one.text === "bỏ qua"));
    });

    it("shows a board's refusal until the next send", async () => {
      await up(boards.mine, "event", { deviceId: boards.mine, seq: 3, kind: "ERROR", code: "ACTIVITIES_INVALID", commandId: "bon_phan" });
      const refused = await as("engineer").get(`/api/devices/${boards.mine}/activities`);
      assert.equal(refused.body.refusal, "ACTIVITIES_INVALID:bon_phan");
      assert.equal((await as("owner").get(`/api/devices/${boards.mine}/activities`)).body.refusal, null);
      await send([boards.mine]);
      assert.equal((await as("engineer").get(`/api/devices/${boards.mine}/activities`)).body.refusal, null);
    });

    // What a send waits for goes out behind the container's back, after the answer to its last clip.
    const until = async (done: () => boolean): Promise<void> => {
      for (let left = 40; left > 0 && !done(); left -= 1) {
        await sleep(50);
      }
      assert.ok(done());
    };
    const stateOf = async (deviceId: string): Promise<string> => (await as("engineer").get(`/api/devices/${deviceId}`)).body.setState as string;
    // A send publishes the set ahead of writing its row, so the board's state follows the message by a moment.
    const settles = async (deviceId: string, state: string): Promise<void> => {
      for (let left = 40; left > 0 && (await stateOf(deviceId)) !== state; left -= 1) {
        await sleep(50);
      }
      assert.equal(await stateOf(deviceId), state);
    };

    it("holds a send until the last line of the set is spoken, then sends it whole and once", async () => {
      const id = (await as("engineer").get("/api/activities")).body.rows[0].id as string;
      await send([boards.others]);
      const stale = setsTo(boards.others).length;
      const before = setsTo(boards.mine).length;
      await as("engineer")
        .patch(`/api/activities/${id}`)
        .send({ actions: [{ ...photo, skipAfter: 0 }, { kind: "NOTE" }], sayOpen: "vào việc bón phân" });
      assert.deepEqual((await send([boards.mine])).body, { sent: [], waiting: [boards.mine], skipped: [] });
      assert.equal(setsTo(boards.mine).length, before, "a set with a line nobody has spoken reaches no board");
      assert.equal(await stateOf(boards.mine), "VOICING");
      assert.equal((await as("engineer").get(`/api/command-sets/${setId}`)).body.behindCount, 1, "the board that waits for a person, not the one on its way");
      assert.ok((await speakAll()).includes("Vào việc bón phân."));
      await until(() => setsTo(boards.mine).length > before);
      assert.equal(setsTo(boards.mine).length, before + 1);
      const set = setsTo(boards.mine).at(-1) as ActivitySetPayload;
      assert.match(set.activities[0].openClip ?? "", /^[0-9a-f]{8}$/);
      await settles(boards.mine, "SENT");
      assert.equal(setsTo(boards.others).length, stale, "a board on older rules waits for a person");
    });

    it("keeps holding for a line given up on, names it, and goes once it is worded another way", async () => {
      const id = (await as("engineer").get("/api/activities")).body.rows[0].id as string;
      await as("engineer").patch(`/api/activities/${id}`).send({ sayDone: "câu này máy không đọc nổi" });
      const before = setsTo(boards.mine).length;
      assert.deepEqual((await send([boards.mine])).body.waiting, [boards.mine]);
      for (let tries = 0; tries < 3; tries += 1) {
        const job = (await container().claim()).body as Job;
        assert.equal(job.text, "Câu này máy không đọc nổi.");
        assert.equal((await container().fail(job, "MISHEARD:câu nọ")).status, 204);
      }
      const check = (await as("engineer").post(`/api/command-sets/${setId}/check`).send({ deviceIds: [boards.mine] })).body;
      assert.deepEqual([check.waiting, check.failed], [0, ["Câu này máy không đọc nổi."]]);
      assert.equal(setsTo(boards.mine).length, before);
      assert.equal(await stateOf(boards.mine), "VOICING");
      await as("engineer").patch(`/api/activities/${id}`).send({ sayDone: "xong việc bón phân rồi" });
      await speakAll();
      await until(() => setsTo(boards.mine).length === before + 1);
      await settles(boards.mine, "SENT");
    });

    it("sends the set again by itself when a line is read anew, only where the rules have not changed since", async () => {
      const line = (await as("engineer").get("/api/activities")).body.rows[0].open as { text: string; voice: { id: string } };
      const [before, stale] = [setsTo(boards.mine).length, setsTo(boards.others).length];
      const was = (setsTo(boards.mine).at(-1) as ActivitySetPayload).activities[0].openClip;
      assert.equal((await as("engineer").post(`/api/voices/${line.voice.id}/again`)).status, 200);
      const job = (await container().claim()).body as Job;
      assert.equal((await container().deliver(job, `${job.text}!!!`)).status, 204);
      await until(() => setsTo(boards.mine).length === before + 1);
      assert.notEqual((setsTo(boards.mine).at(-1) as ActivitySetPayload).activities[0].openClip, was);
      assert.equal(setsTo(boards.others).length, stale);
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
      const file = wavOf("Vào việc bón phân.!!!");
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
    interface Shot {
      id: string;
      step: number | null;
      noteMs: number;
      ok: boolean | null;
    }
    interface Row {
      id: string;
      noteMs: number;
      noteId: string;
      noteText: string | null;
      noteComing: boolean;
      quality: { ok: boolean } | null;
      entry: { id: string; activityId: string | null; name: string; guided: boolean; state: string; actions: { kind: string; ok: boolean; tries: number }[]; shots: Shot[] } | null;
    }
    const list = async (who: Who = "owner", query = ""): Promise<{ rows: Row[]; total: number }> => (await as(who).get(`/api/captures${query}`)).body;
    const guidedIn = async (state: string): Promise<Row & { entry: NonNullable<Row["entry"]> }> => {
      const found = (await list()).rows.find((row) => row.entry?.guided && row.entry.state === state);
      assert.ok(found?.entry, `an entry ${state}`);
      return { ...found, entry: found.entry };
    };
    let version = 0;

    it("lists a guided entry once, whatever order its captures come in: the picture that passed, its note and every try", async () => {
      version = (setsTo(boards.mine).at(-1) as ActivitySetPayload).version;
      const [short, good] = [record({ version, attempt: 1 }, {}, false), record({ version, attempt: 2 })];
      const note = record({ version, step: 1 }, { noteMs: 2400, noteBytes: 76_844, noteSaved: true }, null);
      const closing = record({ version, step: 2, end: "DONE" }, {}, null);
      for (const one of [closing, note, good, short]) {
        await up(boards.mine, "record", one);
      }
      const page = await list();
      assert.equal(page.total, 1);
      const [row] = page.rows;
      assert.equal(row.quality?.ok, true, "the try that passed stands for the entry, though another came after it");
      assert.equal(row.entry?.name, "Bón phân");
      assert.equal(row.entry?.state, "DONE", "the records that came after the closing one did not open it again");
      assert.equal(row.entry?.guided, true);
      assert.deepEqual(row.entry?.actions, [
        { kind: "PHOTO", objects: ["person"], ok: true, tries: 2 },
        { kind: "NOTE", objects: [], ok: true, tries: 1 },
      ]);
      assert.deepEqual(row.entry?.shots.map(({ step, noteMs, ok }) => ({ step, noteMs, ok })), [
        { step: 0, noteMs: 0, ok: false },
        { step: 0, noteMs: 0, ok: true },
        { step: 1, noteMs: 2400, ok: null },
      ], "the closing record made no capture");
      assert.equal(row.id, row.entry?.shots[1].id);
      assert.deepEqual([row.noteMs, row.noteComing, row.noteId], [2400, true, row.entry?.shots[2].id], "the note goes with the picture");
      const tried = (await as("owner").get(`/api/captures/${row.entry?.shots[0].id as string}`)).body as Row;
      assert.deepEqual([tried.quality?.ok, tried.noteId], [false, row.noteId], "a try opens on its own, with the entry's note");
      const acks = sent.filter((one) => one.topic === "ack").map((one) => (one.payload as { captureSeq: number }).captureSeq);
      for (const one of [closing, good, short]) {
        assert.ok(acks.includes(one.capture.captureSeq), "every record whose parts are in is acked");
      }
      const counts = (await as("owner").get("/api/captures/counts")).body;
      assert.deepEqual(counts.waiting.map((one: { count: number }) => one.count), [1], "the note's sound alone is still on its way");
      assert.equal(counts.total, 1);
      assert.deepEqual(counts.qualities, { SHORT: 0, OK: 1 });
      assert.deepEqual(counts.activities, [{ key: "bon_phan", name: "Bón phân", count: 1 }]);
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
      const stopped = await guidedIn("STOPPED");
      assert.deepEqual(stopped.entry.actions.map((one) => one.ok), [false, false]);
      assert.equal(stopped.quality?.ok, false, "with no picture that passed, the last one stands for the entry");
    });

    it("is its owner's: another account sees none of it, staff see all", async () => {
      const { id } = await guidedIn("DONE");
      assert.equal((await list("other")).total, 0);
      assert.equal((await as("other").get(`/api/captures/${id}`)).status, 404);
      assert.equal((await as("engineer").get(`/api/captures/${id}`)).status, 200);
    });

    it("finds an entry by its kind of work, its note's words and its board", async () => {
      const { id, noteId } = await guidedIn("DONE");
      await db.capture.update({ where: { id: noteId }, data: { noteText: "vườn phía đông" } });
      for (const term of ["bon phan", "phia dong", `may so 2 ${run}`]) {
        assert.ok((await list("owner", `?search=${encodeURIComponent(term)}`)).rows.some((row) => row.id === id), term);
      }
      assert.equal((await list("owner", "?search=khong-co")).total, 0);
      assert.equal((await list("owner", "?search=phia%20dong")).rows[0].noteText, "vườn phía đông");
      assert.equal((await list("owner", "?activity=bon_phan")).total, 2);
    });

    it("lets its owner say which work it really was when the board misheard the name", async () => {
      const other = await as("engineer").post("/api/activities").send({
        name: "Phun thuốc",
        phrase: "phun thuốc",
        actions: [{ kind: "NOTE" }, { kind: "PHOTO", objects: ["person"], checks: [] }],
      });
      const { id, entry } = await guidedIn("DONE");
      const to = (who: Who, activityId: string) => as(who).patch(`/api/journal/${entry.id}`).send({ activityId });
      assert.equal((await to("other", other.body.id)).status, 404);
      const right = await to("owner", other.body.id);
      assert.equal(right.status, 200, right.text);
      assert.deepEqual(right.body, { id: entry.id, name: "Phun thuốc" });
      const now = (await as("owner").get(`/api/captures/${id}`)).body as Row;
      assert.equal(now.entry?.name, "Phun thuốc");
      assert.deepEqual(now.entry?.actions.map((one) => [one.kind, one.ok]), [["NOTE", true], ["PHOTO", true]]);
      const bonPhan = (await as("owner").get("/api/activities/options")).body.rows.find((one: { key: string }) => one.key === "bon_phan");
      await to("owner", bonPhan.id);
      await as("engineer").delete(`/api/activities/${other.body.id as string}`);
    });

    it("lets a person file loose captures under a kind of work and take them out, each in its own place, never a guided one", async () => {
      const loose = [record({}), record({}, {}, false)].map(({ entry: _entry, ...rest }) => rest);
      for (const one of loose) {
        await up(boards.mine, "record", one);
      }
      const free = (await list("owner", "?activity=NONE")).rows.map((row) => row.id);
      assert.equal(free.length, 2);
      const guided = await guidedIn("DONE");
      const activityId = (await as("owner").get("/api/activities/options")).body.rows[0].id as string;
      const assign = (who: Who) => as(who).post("/api/journal/assign").send({ captureIds: [...free, guided.id], activityId });
      assert.deepEqual((await assign("other")).body, { captures: 0, skipped: 3 });
      assert.deepEqual((await assign("owner")).body, { captures: 2, skipped: 1 });
      assert.deepEqual((await assign("owner")).body, { captures: 2, skipped: 1 }, "filing them again moves them");
      assert.equal(await db.journalEntry.count({ where: { deviceId: boards.mine, boot: null } }), 2, "and leaves no empty entry behind");
      const filed = (await list("owner", "?activity=bon_phan")).rows;
      assert.equal(filed.length, 4, "two guided entries and the two filed here");
      assert.deepEqual(filed.filter((row) => free.includes(row.id)).map((row) => [row.entry?.guided, row.entry?.actions.length]), [[false, 0], [false, 0]]);
      assert.equal((await list("owner", "?activity=NONE")).total, 0);
      const counts = (await as("owner").get("/api/captures/counts")).body.activities;
      assert.deepEqual(counts, [{ key: "bon_phan", name: "Bón phân", count: 4 }]);
      const out = await as("owner").post("/api/journal/unassign").send({ captureIds: [...free, guided.id] });
      assert.deepEqual(out.body, { captures: 2, skipped: 1 });
      assert.equal((await list("owner", "?activity=NONE")).total, 2);
      assert.equal(await db.journalEntry.count({ where: { deviceId: boards.mine, boot: null } }), 0, "an entry left empty is gone");
    });

    it("deletes an entry whole, since the list shows it as one", async () => {
      const { id, entry } = await guidedIn("STOPPED");
      const admin = { userId: users.engineer.id, role: "ADMIN" as const };
      const done = await app.select(CapturesModule).get(CapturesService, { strict: true }).remove(admin as Viewer, [id]);
      assert.deepEqual(done, { deleted: 1 });
      assert.equal(await db.capture.count({ where: { id: { in: entry.shots.map((one) => one.id) } } }), 0);
      assert.equal(await db.journalEntry.count({ where: { id: entry.id } }), 0);
    });

    it("keeps the name and the rules of its own time when the kind of work is deleted", async () => {
      const { id } = (await as("engineer").get("/api/activities")).body.rows[0] as { id: string };
      assert.equal((await as("engineer").delete(`/api/activities/${id}`)).status, 204);
      const { entry } = await guidedIn("DONE");
      assert.equal(entry.activityId, null);
      assert.equal(entry.name, "Bón phân");
      assert.equal(entry.actions.length, 2);
      assert.equal((await as("engineer").get(`/api/command-sets/${setId}`)).body.behindCount, 2, "both boards still hold it");
      const bare = await as("engineer").post(`/api/command-sets/${setId}/send`).send({ deviceIds: [boards.mine] });
      assert.equal(bare.body.message, "SET_EMPTY");
    });
  });
  describe("swapping a board's vision model with its pictures' objects", () => {
    let waterId = "";
    const releaseOf = async (version: string) => (await db.release.findFirstOrThrow({ where: { version } })).id;
    const beat = (extra: Record<string, unknown>) =>
      up(boards.mine, "heartbeat", {
        deviceId: boards.mine,
        fw: "0.1.23",
        uptimeS: 60,
        heapInternalFree: 1,
        heapInternalMin: 1,
        dmaOverflows: 0,
        framesDropped: 0,
        cleanDropped: 0,
        eventsDropped: 0,
        ...extra,
      });
    const sentVersion = async () => (await db.device.findUniqueOrThrow({ where: { deviceId: boards.mine } })).activitiesVersion ?? 0;
    const switchOf = async () => (await as("engineer").get(`/api/rollouts/${boards.mine}/vision-switch`)).body as { step: string; dropped: { objects: string[] }[] };
    const otaTo = (deviceId: string) => sent.filter((one) => one.topic === "ota" && one.deviceId === deviceId);
    const objectsOf = async () => (await db.activityAction.findUniqueOrThrow({ where: { activityId_position: { activityId: waterId, position: 0 } } })).objects;
    const start = async (version: string, objects: string[]) =>
      as("engineer").post(`/api/rollouts/${boards.mine}/vision-switch`).send({ releaseId: await releaseOf(version), picks: [{ activityId: waterId, position: 0, objects }] });
    // A set waiting for clips goes once the last one is read: read them, then wait for the version it went out as.
    const settle = async (before: number): Promise<number> => {
      await speakAll();
      for (let tries = 0; tries < 50 && (await sentVersion()) === before; tries++) {
        await sleep(40);
      }
      return sentVersion();
    };

    before(async () => {
      const water = await as("engineer").post("/api/activities").send({ name: "Tưới nước", phrase: "tưới nước", actions: [{ kind: "PHOTO", objects: ["person"], checks: [] }], setIds: [setId] });
      assert.equal(water.status, 200, water.text);
      waterId = water.body.id as string;
      await db.device.update({ where: { deviceId: boards.mine }, data: { chip: "esp32s3", board: "C", visionVersion: vision.farm } });
      await db.device.update({ where: { deviceId: boards.others }, data: { commandSetId: null } });
      const before = await sentVersion();
      await speakAll();
      await as("engineer").post(`/api/command-sets/${setId}/send`).send({ deviceIds: [boards.mine] });
      await beat({ activitiesVersion: await settle(before) });
    });

    it("plans the pictures a new model would leave empty, and none for a model that knows them", async () => {
      const plan = await as("engineer").get(`/api/rollouts/${boards.mine}/vision-switch/plan?releaseId=${await releaseOf(vision.bare)}`);
      assert.equal(plan.status, 200, plan.text);
      assert.deepEqual(plan.body.pictures, [{ activityId: waterId, activityName: "Tưới nước", position: 0, objects: ["person"], sayAsk: null, sayMissing: null }]);
      assert.deepEqual(plan.body.classes.map((one: { name: string }) => one.name), ["cup"]);
      const known = await as("engineer").get(`/api/rollouts/${boards.mine}/vision-switch/plan?releaseId=${await releaseOf(vision.coco)}`);
      assert.deepEqual(known.body.pictures, [], "a model that knows a person empties nothing (negative control)");
      assert.equal((await as("owner").get(`/api/rollouts/${boards.mine}/vision-switch/plan?releaseId=${await releaseOf(vision.bare)}`)).status, 403);
    });

    it("refuses picks naming what the model does not know or no picture, and changes nothing", async () => {
      assert.equal((await start(vision.bare, ["fruit"])).body.message, "VISION_PICKS_INVALID");
      const elsewhere = await as("engineer").post(`/api/rollouts/${boards.mine}/vision-switch`).send({ releaseId: await releaseOf(vision.bare), picks: [{ activityId: waterId, position: 3, objects: ["cup"] }] });
      assert.equal(elsewhere.body.message, "VISION_PICKS_INVALID");
      assert.equal((await as("engineer").post(`/api/rollouts/${boards.mine}/vision-switch`).send({ releaseId: await releaseOf(vision.bare), picks: [] })).status, 400);
      assert.deepEqual(await objectsOf(), ["person"]);
      assert.equal(await db.visionSwitch.count({ where: { deviceId: boards.mine } }), 0);
      assert.equal((await as("engineer").post(`/api/rollouts/${boards.mine}/vision-switch/cancel`)).body.message, "VISION_SWITCH_NOT_RUNNING");
    });

    it("adds the picks beside the old objects, sends the set, and offers the image only once the board runs it", async () => {
      const before = await sentVersion();
      const res = await start(vision.bare, ["cup"]);
      assert.equal(res.status, 201, res.text);
      assert.equal(res.body.step, "SET");
      assert.deepEqual(await objectsOf(), ["person", "cup"], "the old object stays while the board runs the old model");
      assert.equal((await start(vision.bare, ["cup"])).body.message, "VISION_SWITCH_RUNNING");
      const version = await settle(before);
      assert.ok(version > before, "the set went out with the picks");
      assert.ok(setsTo(boards.mine).at(-1)?.names.includes("cup"));
      assert.equal((await as("engineer").post(`/api/rollouts/${boards.mine}/vision-switch/retry`)).body.message, "VISION_SWITCH_NOT_AT_OTA");
      const offers = otaTo(boards.mine).length;
      await beat({ activitiesVersion: before });
      assert.equal((await switchOf()).step, "SET", "the old set still runs: no image yet (negative control)");
      assert.equal(otaTo(boards.mine).length, offers);
      await beat({ activitiesVersion: version });
      assert.equal((await switchOf()).step, "OTA");
      assert.equal(otaTo(boards.mine).length, offers + 1, "the image goes once the board runs the set that holds a cup");
      assert.equal(await db.auditLog.count({ where: { action: "vision.switch", subjectId: boards.mine } }), 1);
    });

    it("keeps the old objects another board on the set still needs, and ends", async () => {
      await db.device.update({ where: { deviceId: boards.others }, data: { commandSetId: setId, visionVersion: vision.farm } });
      try {
        await beat({ vision: vision.coco });
        assert.equal((await switchOf()).step, "OTA", "another image than the release's moves nothing (negative control)");
        await beat({ vision: vision.bare });
        const ended = await switchOf();
        assert.deepEqual([ended.step, ended.dropped], ["DONE", []]);
        assert.deepEqual(await objectsOf(), ["person", "cup"], "the other board's model knows a person, not a cup");
      } finally {
        await db.device.update({ where: { deviceId: boards.others }, data: { commandSetId: null } });
      }
    });

    it("drops the old objects once the board runs the new model and no board needs them, then sends the set", async () => {
      const before = await sentVersion();
      assert.equal((await start(vision.tool, ["tool"])).status, 201);
      const version = await settle(before);
      await beat({ activitiesVersion: version });
      assert.equal((await switchOf()).step, "OTA");
      await beat({ vision: vision.tool });
      assert.equal((await switchOf()).step, "PRUNE");
      assert.deepEqual(await objectsOf(), ["tool"]);
      const pruned = await settle(version);
      assert.ok(setsTo(boards.mine).at(-1)?.names.every((name) => name === "tool"), "the set without a person or a cup went out");
      await beat({ activitiesVersion: version });
      assert.equal((await switchOf()).step, "PRUNE", "until the board runs that set (negative control)");
      await beat({ activitiesVersion: pruned });
      const ended = await switchOf();
      assert.equal(ended.step, "DONE");
      assert.deepEqual(ended.dropped.map((one) => one.objects), [["person", "cup"]]);
    });

    it("keeps a picture's own lines until the board runs the new model, then writes the ones given, read ahead of need", async () => {
      const actionOf = async () => db.activityAction.findUniqueOrThrow({ where: { activityId_position: { activityId: waterId, position: 0 } } });
      await db.activityAction.update({ where: { activityId_position: { activityId: waterId, position: 0 } }, data: { sayAsk: "Mời chụp cái cuốc.", sayMissing: null } });
      const plan = await as("engineer").get(`/api/rollouts/${boards.mine}/vision-switch/plan?releaseId=${await releaseOf(vision.bare)}`);
      assert.deepEqual(plan.body.pictures[0], { activityId: waterId, activityName: "Tưới nước", position: 0, objects: ["tool"], sayAsk: "Mời chụp cái cuốc.", sayMissing: null });
      const pressed = async (pick: Record<string, unknown>) =>
        as("engineer").post(`/api/rollouts/${boards.mine}/vision-switch`).send({ releaseId: await releaseOf(vision.bare), picks: [{ activityId: waterId, position: 0, objects: ["cup"], ...pick }] });
      const unread = await pressed({ sayAsk: "Chụp 2 cái cốc" });
      assert.deepEqual([unread.status, unread.body.message, unread.body.fields], [400, "LINE_CHARS", ["picks.0.sayAsk"]]);
      assert.deepEqual((await actionOf()).objects, ["tool"], "a line nobody can read changes nothing");

      const before = await sentVersion();
      const res = await pressed({ sayAsk: "mời chụp cốc nước" });
      assert.equal(res.status, 201, res.text);
      assert.equal((await actionOf()).sayAsk, "Mời chụp cái cuốc.", "the old model still looks for the old object");
      const version = await settle(before);
      const clips = async () => (await db.voiceClip.findMany({ where: { state: "READY" } })).map((one) => one.text);
      assert.ok((await clips()).includes("Mời chụp cốc nước."), "the last step's line is read while the image is on its way");
      await beat({ activitiesVersion: version });
      await beat({ vision: vision.bare });
      assert.deepEqual([(await switchOf()).step, (await actionOf()).sayAsk, (await actionOf()).objects], ["PRUNE", "Mời chụp cốc nước.", ["cup"]]);
      const pruned = await sentVersion();
      assert.ok(pruned > version, "with every line read ahead the last set goes at once, with no clip to wait for");
      await beat({ activitiesVersion: pruned });
      assert.equal((await switchOf()).step, "DONE");
    });

    it("moves a board to another set of work once it runs the new model, which sees that set's pictures", async () => {
      const dig = await as("engineer").post("/api/activities").send({ name: "Làm đất", phrase: "làm đất", actions: [{ kind: "PHOTO", objects: ["cup"], checks: [] }], setIds: [] });
      assert.equal(dig.status, 200, dig.text);
      const other = await as("engineer").post("/api/command-sets").send({ name: `Vườn mới ${run}`, kind: "ACTIVITIES", activityIds: [dig.body.id] });
      assert.equal(other.status, 200, other.text);
      const otherId = other.body.id as string;
      const pressed = async (body: Record<string, unknown>) =>
        as("engineer").post(`/api/rollouts/${boards.mine}/vision-switch`).send({ releaseId: await releaseOf(vision.tool), ...body });
      const planned = async () => (await as("engineer").get(`/api/rollouts/${boards.mine}/vision-switch/plan?releaseId=${await releaseOf(vision.tool)}`)).body.sets as { id: string }[];
      assert.deepEqual((await planned()).find((one) => one.id === otherId), { id: otherId, name: `Vườn mới ${run}`, activities: 1, emptied: 1 });
      assert.ok(!(await planned()).some((one) => one.id === setId), "the board's own set is no set to move to");
      assert.equal((await pressed({ setId: otherId })).body.message, "VISION_SET_LACKS_OBJECTS", "the new model knows no cup (negative control)");
      assert.equal((await pressed({ setId })).body.message, "VISION_SET_INVALID", "the set the board runs");
      assert.equal((await pressed({ setId: "00000000-0000-4000-8000-000000000000" })).body.message, "VISION_SET_INVALID", "a set that is gone");
      assert.equal((await pressed({})).status, 400);
      assert.equal((await pressed({ setId: otherId, picks: [{ activityId: waterId, position: 0, objects: ["tool"] }] })).status, 400);
      assert.equal(await db.visionSwitch.count({ where: { deviceId: boards.mine, targetId: otherId } }), 0);

      const seen = await as("engineer").patch(`/api/activities/${dig.body.id}`).send({ actions: [{ kind: "PHOTO", objects: ["tool"], checks: [] }] });
      assert.equal(seen.status, 200, `${seen.text}: a set is made ahead of the model no board runs yet`);
      const [before, offers] = [await sentVersion(), otaTo(boards.mine).length];
      const res = await pressed({ setId: otherId });
      assert.equal(res.status, 201, res.text);
      assert.deepEqual([res.body.step, res.body.target, res.body.picks], ["OTA", { id: otherId, name: `Vườn mới ${run}` }, []]);
      assert.equal(otaTo(boards.mine).length, offers + 1, "the image goes at once though the set held now has a picture it would empty");
      assert.equal(await sentVersion(), before, "no set goes while the old model runs");
      assert.equal((await as("engineer").delete(`/api/command-sets/${otherId}`)).body.message, "COMMAND_SET_IN_USE", "the set a switch moves to stays");
      await beat({ activitiesVersion: before, vision: vision.bare });
      assert.equal((await switchOf()).step, "OTA", "the old model moves nothing (negative control)");
      await beat({ activitiesVersion: before, vision: vision.tool });
      assert.equal((await switchOf()).step, "PRUNE");
      const moved = await settle(before);
      assert.deepEqual(setsTo(boards.mine).at(-1)?.names, ["tool"]);
      assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId: boards.mine } })).commandSetId, otherId);
      await beat({ activitiesVersion: before, vision: vision.tool });
      assert.equal((await switchOf()).step, "PRUNE", "until the board runs that set (negative control)");
      await beat({ activitiesVersion: moved, vision: vision.tool });
      assert.equal((await switchOf()).step, "DONE");
    });
  });

  describe("the work a board's button begins", () => {
    const names = (body: { activities: { name: string }[] }) => body.activities.map((one) => one.name).sort();
    const actions = [{ kind: "NOTE" }];
    const made = { other: "", plain: "", set: "" };

    before(async () => {
      const row = { name: "Việc khác", phrase: "việc khác", actions: { create: [{ position: 0, kind: "NOTE" as const, objects: [], checks: [] }] } };
      made.other = (await db.activity.upsert({ where: { key: JOURNAL_OTHER_KEY }, create: { key: JOURNAL_OTHER_KEY, ...row }, update: {} })).id;
      made.plain = (await as("engineer").post("/api/activities").send({ name: "Tỉa cành", phrase: "tỉa cành", actions, setIds: [] })).body.id as string;
    });

    it("is in every set of work, named or not, and in no set of commands", async () => {
      const bare = await as("engineer").post("/api/command-sets").send({ name: `trống ${run}`, kind: "ACTIVITIES", activityIds: [] });
      assert.equal(bare.status, 200, bare.text);
      assert.deepEqual(names(bare.body), ["Việc khác"]);
      made.set = bare.body.id as string;
      const named = await as("engineer").patch(`/api/command-sets/${made.set}`).send({ activityIds: [made.other, made.plain] });
      assert.deepEqual(names(named.body), ["Tỉa cành", "Việc khác"], "named, it is there once");
      const unnamed = await as("engineer").patch(`/api/command-sets/${made.set}`).send({ activityIds: [made.plain] });
      assert.deepEqual(names(unnamed.body), ["Tỉa cành", "Việc khác"], "left out, it stays");
      const gone = await as("engineer").patch(`/api/command-sets/${made.set}`).send({ activityIds: [randomUUID()] });
      assert.equal(gone.body.message, "ACTIVITY_NOT_FOUND", "a kind of work that is gone is still told (negative control)");
      const lights = await as("engineer").post("/api/command-sets").send({ name: `đèn ${run}`, commands: [{ id: "bat_den", text: "bật đèn" }] });
      assert.deepEqual([lights.status, names(lights.body)], [200, []], "commands hold no work (negative control)");
    });

    it("cannot be deleted or taken out, while its words can change and other work can go", async () => {
      const path = `/api/activities/${made.other}`;
      const refused = await as("engineer").delete(path);
      assert.deepEqual([refused.status, refused.body.message], [409, "ACTIVITY_BUILT_IN"]);
      const out = await as("engineer").patch(path).send({ setIds: [] });
      assert.deepEqual([out.status, out.body.message], [409, "ACTIVITY_BUILT_IN"]);
      const worded = await as("engineer").patch(path).send({ sayOpen: "mời bạn ghi việc khác" });
      assert.deepEqual([worded.status, worded.body.open.text], [200, "Mời bạn ghi việc khác."]);
      assert.ok((worded.body.sets as { id: string }[]).some((one) => one.id === made.set));
      assert.equal((await as("engineer").delete(`/api/activities/${made.plain}`)).status, 204, "any other work goes (negative control)");
      assert.deepEqual(names((await as("engineer").get(`/api/command-sets/${made.set}`)).body), ["Việc khác"]);
    });
  });
});
