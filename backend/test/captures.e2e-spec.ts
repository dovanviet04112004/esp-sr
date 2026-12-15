import assert from "node:assert/strict";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import type { RecordPayload } from "../src/common/generated/record.js";
import {
  CHUNK_FLAG_FULL,
  CHUNK_FLAG_LATE,
  CHUNK_FLAG_PREVIEW,
  CHUNK_HEADER_BYTES,
  CHUNK_MAGIC_U32,
  CHUNK_VERSION,
  type ChunkHeader,
} from "../src/common/generated/vision.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { CapturesModule } from "../src/modules/captures/captures.module.js";
import { typedDay } from "../src/modules/captures/captures.service.js";
import { BOARD_FEED, type BoardFeed } from "../src/modules/devices/devices.feed.js";
import { ChunkError, ChunkJoiner, parseChunk } from "../src/modules/mqtt/chunks.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const PICTURE = Buffer.from(Array.from({ length: 768 }, (_, at) => at % 256));
const NOTE = Buffer.from(Array.from({ length: 500 }, (_, at) => (at * 7) % 256));
const RX = new Date("2026-11-11T12:00:10.000Z");

type Who = "admin" | "engineer" | "owner" | "other";

/** One chunk of contracts/vision.yaml, as net_mqtt_publish_chunks lays it out; change breaks one field on purpose. */
function chunk(data: Buffer, index: number, count: number, change: Partial<ChunkHeader> = {}): Buffer {
  const fields: ChunkHeader = {
    magic: CHUNK_MAGIC_U32,
    version: CHUNK_VERSION,
    index,
    count,
    flags: CHUNK_FLAG_FULL,
    boot: 7,
    seq: 2,
    total_bytes: data.length,
    crc32: crc32(data),
    ...change,
  };
  const header = Buffer.alloc(CHUNK_HEADER_BYTES);
  header.writeUInt32LE(fields.magic, 0);
  header.writeUInt16LE(fields.version, 4);
  header.writeUInt16LE(fields.index, 6);
  header.writeUInt16LE(fields.count, 8);
  header.writeUInt16LE(fields.flags, 10);
  header.writeUInt32LE(fields.boot, 12);
  header.writeUInt32LE(fields.seq, 16);
  header.writeUInt32LE(fields.total_bytes, 20);
  header.writeUInt32LE(fields.crc32, 24);
  return Buffer.concat([header, data]);
}

/** A file cut into chunks of the given sizes, every chunk naming the whole. */
function chunksOf(file: Buffer, sizes: number[], change: Partial<ChunkHeader> = {}): Buffer[] {
  let at = 0;
  return sizes.map((size, index) => {
    const part = file.subarray(at, at + size);
    at += size;
    return chunk(part, index, sizes.length, { total_bytes: file.length, crc32: crc32(part), ...change });
  });
}

function sensorsOf(deviceId: string): NonNullable<RecordPayload["sensors"]> {
  return {
    deviceId,
    boot: 7,
    uptimeS: 40,
    gps: { hasFix: true, latE7: 210285000, lonE7: 1058542000, satellites: 7, inView: 9, antennaOpen: false },
    ir: { active: false, hits: 3 },
    motion: { accelMg: [1, 2, 1000], gyroDpsE1: [0, 1, 0], tempCE1: 312 },
    adc: { channelsMv: [10, 20, 30, 40] },
  };
}

function recordOf(deviceId: string, change: Partial<RecordPayload["capture"]> = {}, parts: Partial<RecordPayload> = {}): RecordPayload {
  return {
    capture: {
      deviceId,
      boot: 7,
      captureSeq: 2,
      mode: "PHOTO",
      uptimeMs: 40_000,
      sentBoot: 7,
      sentUptimeMs: 46_000,
      late: false,
      imageBytes: PICTURE.length,
      sent: true,
      saved: true,
      noteMs: 0,
      noteBytes: 0,
      noteDropped: 0,
      noteSaved: false,
      ...change,
    },
    detections: {
      deviceId,
      boot: change.boot ?? 7,
      captureSeq: change.captureSeq ?? 2,
      width: 384,
      height: 512,
      detectMs: 1840,
      boxes: [
        { name: "cup", scorePermille: 720, x1: 10, y1: 20, x2: 60, y2: 120 },
        { name: "person", scorePermille: 880, x1: 100, y1: 40, x2: 300, y2: 500 },
      ],
    },
    sensors: sensorsOf(deviceId),
    ...parts,
  };
}

function binary(res: request.Response, done: (error: Error | null, body: Buffer) => void): void {
  const parts: Buffer[] = [];
  res.on("data", (part: Buffer) => parts.push(part));
  res.on("end", () => done(null, Buffer.concat(parts)));
}

describe("board C's captures from MQTT chunks to the Ảnh pages (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const boards = { mine: `sr-cap-${run}`, others: `sr-cax-${run}`, waiting: `sr-cpw-${run}` };
  const users = {} as Record<Who, { id: string; token: string }>;
  const acks: { deviceId: string; boot: number; captureSeq: number }[] = [];
  const objects = new Map<string, Buffer>();
  const feeds: BoardFeed[] = [];
  let seq = 100;

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const up = (deviceId: string, topic: "image" | "note" | "record", body: Buffer | RecordPayload, receivedAt = new Date()) =>
    mqtt.ingest(`sr/${deviceId}/up/${topic}`, Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)), false, receivedAt);
  const acked = (deviceId: string) => acks.filter((one) => one.deviceId === deviceId).map(({ boot, captureSeq }) => `${boot}/${captureSeq}`);
  const capturesOf = (deviceId: string) => db.capture.findMany({ where: { deviceId }, include: { detections: true }, orderBy: { createdAt: "asc" } });
  // Each case takes its own capture name, so the cases never meet.
  const fresh = () => ({ boot: 7, seq: (seq += 1) });

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    mqtt.send = async (topic, deviceId, payload) => {
      if (topic === "ack") {
        acks.push({ deviceId, ...(payload as { boot: number; captureSeq: number }) });
      }
    };
    // A store in memory: the suite never writes the live MinIO.
    const minio = app.select(CapturesModule).get(MinioService, { strict: true });
    minio.store = async (bucket, key, bytes) => {
      objects.set(`${bucket}/${key}`, Buffer.from(bytes));
    };
    minio.remove = async (bucket, keys) => {
      for (const key of keys) {
        objects.delete(`${bucket}/${key}`);
      }
    };
    minio.read = async (bucket, key, offset = 0, length) => {
      const held = objects.get(`${bucket}/${key}`);
      return held ? Readable.from([held.subarray(offset, length === undefined ? undefined : offset + length)]) : null;
    };
    app.get(EventEmitter2).on(BOARD_FEED, (news: BoardFeed) => feeds.push(news));
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { admin: "ADMIN", engineer: "ENGINEER", owner: "USER", other: "USER" };
    for (const [who, role] of Object.entries(roles) as [Who, Role][]) {
      const email = `${who}-cap-${run}@test.local`;
      const phone = role === "USER" ? `09${String(randomInt(1e8)).padStart(8, "0")}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    await db.device.createMany({
      data: [
        { deviceId: boards.mine, name: `Phòng khách ${run}`, status: "ACTIVE", online: true, ownerId: users.owner.id, board: "C" },
        { deviceId: boards.others, status: "ACTIVE", online: true, ownerId: users.other.id, board: "C" },
        { deviceId: boards.waiting, status: "PENDING", online: true, board: "C" },
      ],
    });
  });

  beforeEach(() => {
    feeds.length = 0;
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.device.deleteMany({ where: { deviceId: { in: Object.values(boards) } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: Object.values(boards) } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  describe("chunks, as srhost.vision joins them", () => {
    it("refuses what is not a chunk: too short, wrong magic, wrong version, an index past the count, a bad crc32", () => {
      const cases: [Buffer, RegExp][] = [
        [Buffer.from("short"), /shorter/],
        [chunk(PICTURE, 0, 1, { magic: 1 }), /magic/],
        [chunk(PICTURE, 0, 1, { version: 99 }), /version/],
        [chunk(PICTURE, 3, 3), /chunk 3 of 3/],
        [chunk(PICTURE, 0, 1, { crc32: 1 }), /crc32/],
      ];
      for (const [body, reason] of cases) {
        assert.throws(() => parseChunk(body), (error: unknown) => error instanceof ChunkError && reason.test(error.message));
      }
      assert.equal(parseChunk(chunk(PICTURE, 0, 1)).data.length, PICTURE.length);
    });

    it("joins chunks in any order, ignores one sent twice, and refuses chunks that disagree", () => {
      const joiner = new ChunkJoiner(1 << 20);
      const [first, second, third] = chunksOf(PICTURE, [300, 300, 168]).map((body) => parseChunk(body));
      assert.ok(first && second && third);
      assert.equal(joiner.add("sr-test", "image", third.header, third.data).file, null);
      assert.equal(joiner.add("sr-test", "image", first.header, first.data).file, null);
      assert.equal(joiner.add("sr-test", "image", first.header, first.data).file, null);
      assert.deepEqual(joiner.add("sr-test", "image", second.header, second.data).file, PICTURE);
      const other = parseChunk(chunk(PICTURE.subarray(0, 10), 1, 2, { total_bytes: PICTURE.length, crc32: crc32(PICTURE.subarray(0, 10)) }));
      assert.throws(() => joiner.add("sr-test", "image", other.header, other.data), /its file 3/);
      const short = parseChunk(chunk(PICTURE, 0, 1, { total_bytes: PICTURE.length + 1 }));
      assert.throws(() => new ChunkJoiner(1 << 20).add("sr-test", "image", short.header, short.data), /header says/);
      const huge = parseChunk(chunk(PICTURE, 0, 1, { total_bytes: 1 << 21 }));
      assert.throws(() => new ChunkJoiner(1 << 20).add("sr-test", "image", huge.header, huge.data), /over/);
    });

    it("forgets a file whose chunks stop coming", () => {
      const joiner = new ChunkJoiner(1 << 20);
      const [first] = chunksOf(PICTURE, [300, 468]).map((body) => parseChunk(body));
      assert.ok(first);
      joiner.add("sr-test", "image", first.header, first.data, 0);
      assert.equal(joiner.pending, 1);
      const later = parseChunk(chunk(PICTURE, 0, 1, { seq: 3 }));
      joiner.add("sr-test", "image", later.header, later.data, 61_000);
      assert.equal(joiner.pending, 1, "only the new file is open");
    });

    it("reads a day typed as people write it, in the system's zone", () => {
      const now = new Date("2026-12-04T03:00:00.000Z");
      assert.equal(typedDay("4/12", "Asia/Ho_Chi_Minh", now), "2026-12-04");
      assert.equal(typedDay("04/12/2025", "Asia/Ho_Chi_Minh", now), "2025-12-04");
      assert.equal(typedDay("2026-12-04", "Asia/Ho_Chi_Minh", now), "2026-12-04");
      assert.equal(typedDay("31/2", "Asia/Ho_Chi_Minh", now), null);
      assert.equal(typedDay("person", "Asia/Ho_Chi_Minh", now), null);
    });
  });

    it("keeps a file a slow link still feeds, however long ago its first chunk came", () => {
      const joiner = new ChunkJoiner(1 << 20);
      const [first, second, third] = chunksOf(PICTURE, [300, 300, 168]).map((body) => parseChunk(body));
      assert.ok(first && second && third);
      assert.equal(joiner.add("sr-test", "image", first.header, first.data, 0).file, null);
      assert.equal(joiner.add("sr-test", "image", second.header, second.data, 50_000).file, null);
      assert.deepEqual(joiner.add("sr-test", "image", third.header, third.data, 100_000).file, PICTURE);
    });

  describe("intake", () => {
    it("keeps a photo whose chunks came in any order, writes its boxes and sensors, then acks it once stored", async () => {
      const name = fresh();
      const parts = chunksOf(PICTURE, [300, 300, 168], { seq: name.seq });
      for (const body of [parts[2], parts[0], parts[1]]) {
        assert.ok(body);
        assert.equal(await up(boards.mine, "image", body), true);
      }
      assert.deepEqual(acked(boards.mine), [], "no ack before the record");
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq }), RX);
      assert.deepEqual(acked(boards.mine), [`7/${name.seq}`]);
      const [capture] = (await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq));
      assert.ok(capture);
      assert.equal(capture.mode, "PHOTO");
      assert.equal(capture.clock, "RECEIVED");
      assert.equal(capture.takenAt?.toISOString(), "2026-11-11T12:00:04.000Z");
      assert.deepEqual(capture.detections.map((one) => one.name).sort(), ["cup", "person"]);
      assert.equal((capture.sensors as { ir: { hits: number } }).ir.hits, 3);
      assert.equal(capture.latE7, 210285000);
      assert.deepEqual(objects.get(`captures/${capture.imageKey}`), PICTURE);
      assert.equal(feeds.filter((one) => one.feed === "capture" && one.deviceId === boards.mine).length, 1);
    });

    it("places a capture where the record's fused place says it was, with its accuracy, before the GPS fix", async () => {
      const name = fresh();
      for (const body of chunksOf(PICTURE, [300, 300, 168], { seq: name.seq })) {
        assert.equal(await up(boards.mine, "image", body), true);
      }
      const place = { hasFix: true, latE7: 210285123, lonE7: 1058542456, accuracyDm: 19, source: "FUSED" as const };
      const sensors = { ...sensorsOf(boards.mine), place };
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq }, { sensors }), RX);
      const [capture] = (await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq));
      assert.ok(capture);
      assert.deepEqual([capture.latE7, capture.lonE7, capture.placeAccuracyDm], [210285123, 1058542456, 19]);
    });

    it("places a capture taken in a stop its track already holds at the stop's place, only when that places better", async () => {
      const hour = 3_600_000;
      const shotAt = Date.now() - hour;
      const stopAt = (latE7: number, accuracyDm: number, from: number, to: number) => ({
        deviceId: boards.mine,
        at: new Date(to),
        kind: "STOP" as const,
        boot: 7n,
        latE7,
        lonE7: 1058500000,
        accuracyDm,
        stillFrom: new Date(from),
        stillTo: new Date(to),
      });
      // A good stop around the first shot, a worse one around the second, which keeps its own place.
      await db.trackPoint.createMany({
        data: [stopAt(210300000, 11, shotAt - hour / 2, shotAt + hour / 4), stopAt(210400000, 25, shotAt + hour / 2, shotAt + (3 * hour) / 4)],
      });
      const place = { hasFix: true, latE7: 210285123, lonE7: 1058542456, accuracyDm: 19, source: "FUSED" as const };
      const placed: [number | null, number | null][] = [];
      for (const utcMs of [shotAt, shotAt + (5 * hour) / 8]) {
        const name = fresh();
        for (const body of chunksOf(PICTURE, [300, 300, 168], { seq: name.seq })) {
          assert.equal(await up(boards.mine, "image", body), true);
        }
        const record = recordOf(boards.mine, { captureSeq: name.seq, utcMs }, { sensors: { ...sensorsOf(boards.mine), place } });
        await up(boards.mine, "record", record, RX);
        const [capture] = (await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq));
        placed.push([capture?.latE7 ?? null, capture?.placeAccuracyDm ?? null]);
      }
      assert.deepEqual(placed, [
        [210300000, 11],
        [210285123, 19],
      ]);
    });

    it("acks a capture whose record came first once its picture lands, and the same chunks twice change nothing", async () => {
      const name = fresh();
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq }), RX);
      assert.deepEqual(acked(boards.mine).filter((one) => one === `7/${name.seq}`), []);
      await up(boards.mine, "image", chunk(PICTURE, 0, 1, { seq: name.seq }));
      await up(boards.mine, "image", chunk(PICTURE, 0, 1, { seq: name.seq }));
      assert.deepEqual(acked(boards.mine).filter((one) => one === `7/${name.seq}`), [`7/${name.seq}`]);
      assert.equal((await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq)).length, 1);
    });

    it("acks a resend again without a second row, and takes the clock a resend brings", async () => {
      const name = fresh();
      await up(boards.mine, "image", chunk(PICTURE, 0, 1, { seq: name.seq }));
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq }), RX);
      await up(boards.mine, "image", chunk(PICTURE, 0, 1, { seq: name.seq, flags: CHUNK_FLAG_FULL | CHUNK_FLAG_LATE }));
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq, late: true, sentBoot: 8, utcMs: 1794554866250 }));
      assert.deepEqual(acked(boards.mine).filter((one) => one === `7/${name.seq}`), [`7/${name.seq}`, `7/${name.seq}`]);
      const held = (await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq));
      assert.equal(held.length, 1);
      assert.equal(held[0]?.clock, "BOARD");
      assert.equal(held[0]?.takenAt?.toISOString(), "2026-11-13T07:27:46.250Z");
      assert.equal(held[0]?.late, false, "late says how the first record came");
    });

    it("leaves the time unknown for a record from an earlier run that has no timed capture, and lists it by when it came", async () => {
      const name = { boot: 40, seq: fresh().seq };
      await up(boards.mine, "record", recordOf(boards.mine, { boot: name.boot, captureSeq: name.seq, sentBoot: 41, imageBytes: 0 }, { detections: undefined }), RX);
      const [held] = (await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq));
      assert.equal(held?.clock, "UNKNOWN");
      assert.equal(held?.takenAt, null);
      assert.equal(held?.listedAt.toISOString(), RX.toISOString());
      assert.equal(held?.imageKey, null);
      assert.equal(held?.width, null);
    });

    it("places a run with no clock just before the next timed run, then dates it from a timed capture of its own", async () => {
      const bare = (boot: number, captureSeq: number, uptimeMs: number, change: Partial<RecordPayload["capture"]> = {}) =>
        recordOf(boards.mine, { boot, captureSeq, uptimeMs, sentBoot: boot + 1, sentUptimeMs: 5_000, imageBytes: 0, ...change }, { detections: undefined });
      const ofRun = async (boot: number) =>
        (await db.capture.findMany({ where: { deviceId: boards.mine, boot: BigInt(boot) }, orderBy: { uptimeMs: "asc" } })).map((one) => [
          one.clock,
          one.takenAt?.toISOString() ?? null,
          one.listedAt.toISOString(),
        ]);
      await up(boards.mine, "record", bare(30, 1, 10_000), RX);
      await up(boards.mine, "record", bare(30, 2, 20_000), RX);
      assert.deepEqual(await ofRun(30), [
        ["UNKNOWN", null, RX.toISOString()],
        ["UNKNOWN", null, RX.toISOString()],
      ]);
      await up(boards.mine, "record", bare(31, 1, 4_000, { sentBoot: 31, utcMs: Date.parse("2026-11-12T08:00:00.000Z") }), RX);
      assert.deepEqual(
        await ofRun(30),
        [
          ["UNKNOWN", null, "2026-11-12T07:59:49.999Z"],
          ["UNKNOWN", null, "2026-11-12T07:59:59.999Z"],
        ],
        "just before the later run's first timed capture, as far apart as their uptime",
      );
      await up(boards.mine, "record", bare(30, 3, 30_000, { utcMs: Date.parse("2026-11-11T21:00:30.000Z") }), RX);
      assert.deepEqual(await ofRun(30), [
        ["RUN", "2026-11-11T21:00:10.000Z", "2026-11-11T21:00:10.000Z"],
        ["RUN", "2026-11-11T21:00:20.000Z", "2026-11-11T21:00:20.000Z"],
        ["BOARD", "2026-11-11T21:00:30.000Z", "2026-11-11T21:00:30.000Z"],
      ]);
    });

    it("stores a DETECT that older firmware left on its card as a PHOTO, never refusing it", async () => {
      const name = fresh();
      await up(boards.mine, "image", chunk(PICTURE, 0, 1, { seq: name.seq, flags: CHUNK_FLAG_FULL | CHUNK_FLAG_LATE }));
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq, mode: "DETECT", late: true }));
      const [held] = (await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq));
      assert.equal(held?.mode, "PHOTO");
      assert.ok(acked(boards.mine).includes(`7/${name.seq}`));
    });

    it("keeps a journal entry's note beside its picture and acks only once both are in", async () => {
      const name = fresh();
      const record = recordOf(boards.mine, { captureSeq: name.seq, mode: "JOURNAL", noteMs: 4200, noteBytes: NOTE.length, noteSaved: true });
      await up(boards.mine, "image", chunk(PICTURE, 0, 1, { seq: name.seq }));
      await up(boards.mine, "record", record, RX);
      assert.ok(!acked(boards.mine).includes(`7/${name.seq}`), "the note is still out");
      await up(boards.mine, "note", chunk(NOTE, 0, 1, { seq: name.seq, flags: 0 }));
      assert.ok(acked(boards.mine).includes(`7/${name.seq}`));
      const [held] = (await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq));
      assert.equal(held?.mode, "JOURNAL");
      assert.equal(held?.noteMs, 4200);
      assert.deepEqual(objects.get(`captures/${held?.noteKey}`), NOTE);
    });

    it("keeps a name handed out again after a lost NVS as a second capture, its picture beside the first", async () => {
      const name = fresh();
      const again = Buffer.from(PICTURE).reverse();
      await up(boards.mine, "image", chunk(PICTURE, 0, 1, { seq: name.seq }));
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq }), RX);
      await up(boards.mine, "image", chunk(again, 0, 1, { seq: name.seq }));
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq, uptimeMs: 90_000, sentUptimeMs: 95_000 }), RX);
      const held = (await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq));
      assert.equal(held.length, 2);
      assert.notEqual(held[0]?.imageKey, held[1]?.imageKey);
      assert.deepEqual(objects.get(`captures/${held[0]?.imageKey}`), PICTURE);
      assert.deepEqual(objects.get(`captures/${held[1]?.imageKey}`), again);
    });

    it("never keeps a preview frame", async () => {
      const name = fresh();
      await up(boards.mine, "image", chunk(PICTURE, 0, 1, { seq: name.seq, flags: CHUNK_FLAG_PREVIEW }));
      assert.equal(await db.captureArrival.count({ where: { deviceId: boards.mine, captureSeq: BigInt(name.seq) } }), 0);
    });
  });

  describe("vision version", () => {
    const record = async (boot: number, sentBoot: number, boxes = true) => {
      const captureSeq = fresh().seq;
      const body = recordOf(boards.mine, { boot, captureSeq, sentBoot, imageBytes: 0 }, boxes ? {} : { detections: undefined });
      await up(boards.mine, "record", body, RX);
      const [held] = (await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(captureSeq));
      assert.ok(held, `boot ${boot} sent in ${sentBoot}`);
      return held.visionVersion;
    };

    it("stamps the vision image that ran detect from the board's run, and lists and counts captures by it", async () => {
      const [first, second] = [`vis-a-${run}`, `vis-b-${run}`];
      await db.device.update({ where: { deviceId: boards.mine }, data: { visionVersion: first } });
      assert.equal(await record(60, 60), first, "sent in its own run: the version the board reports");
      assert.equal(await record(60, 60, false), null, "no detect, no version");
      await db.device.update({ where: { deviceId: boards.mine }, data: { visionVersion: second } });
      assert.equal(await record(60, 61), first, "sent from a later run: its own run's version, not the one now");
      assert.equal(await record(59, 61), null, "a run nothing stamped stays unknown, never guessed");
      assert.equal(await record(61, 61), second);
      const counts = await as("owner").get(`/api/captures/counts?deviceId=${boards.mine}`);
      assert.equal(counts.status, 200, counts.text);
      assert.deepEqual([counts.body.versions[first], counts.body.versions[second]], [2, 1]);
      const listed = await as("owner").get(`/api/captures?deviceId=${boards.mine}&vision=${first}`);
      assert.equal(listed.body.total, 2);
      assert.ok(listed.body.rows.every((row: { visionVersion: string }) => row.visionVersion === first));
      const narrowed = await as("owner").get(`/api/captures/counts?deviceId=${boards.mine}&vision=${first}`);
      assert.equal(narrowed.body.versions[second], 1, "the version's own counts ignore the version picked");
    });
  });

  describe("picture check", () => {
    it("keeps the board's verdict, tells the owner of a live picture that falls short, and lists and counts by it", async () => {
      const short = { ok: false, reasons: ["DARK", "NOTHING"] as ("DARK" | "NOTHING")[], brightness: 33, brightPermille: 1, sharpness: 600 };
      const sound = { ok: true, reasons: [], brightness: 124, brightPermille: 13, sharpness: 126, mainPermille: 214 };
      const names = [fresh(), fresh(), fresh(), fresh()];
      const sent = [
        recordOf(boards.mine, { captureSeq: names[0].seq, imageBytes: 0 }, { quality: short }),
        recordOf(boards.mine, { captureSeq: names[1].seq, imageBytes: 0, late: true }, { quality: short }),
        recordOf(boards.mine, { captureSeq: names[2].seq, imageBytes: 0 }, { quality: sound }),
        recordOf(boards.mine, { captureSeq: names[3].seq, imageBytes: 0 }),
      ];
      for (const record of sent) {
        await up(boards.mine, "record", record, RX);
      }
      const held = await db.capture.findMany({ where: { deviceId: boards.mine, captureSeq: { in: names.map((one) => BigInt(one.seq)) } } });
      const bySeq = new Map(held.map((one) => [Number(one.captureSeq), one]));
      assert.deepEqual(names.map((one) => bySeq.get(one.seq)?.qualityOk ?? null), [false, false, true, null], "unscored stays null");
      assert.deepEqual((bySeq.get(names[0].seq)?.quality as { reasons: string[] }).reasons, ["DARK", "NOTHING"]);
      const told = await db.notification.findMany({ where: { kind: "CAPTURE_RETAKE", deviceId: boards.mine } });
      assert.deepEqual(
        told.map((one) => [one.userId, one.subjectId, one.facts]),
        [[users.owner.id, bySeq.get(names[0].seq)?.id, { reason: "DARK", reasons: 2 }]],
        "only the live short picture, only to whoever took it",
      );

      const listed = await as("owner").get(`/api/captures?deviceId=${boards.mine}&quality=SHORT`);
      assert.equal(listed.status, 200, listed.text);
      const ids = (listed.body.rows as { id: string; quality: { ok: boolean } | null }[]).map((one) => one.id);
      assert.deepEqual(ids.sort(), [bySeq.get(names[0].seq)?.id, bySeq.get(names[1].seq)?.id].sort());
      assert.ok((listed.body.rows as { quality: { ok: boolean } }[]).every((one) => one.quality.ok === false));
      const counts = await as("owner").get(`/api/captures/counts?deviceId=${boards.mine}&quality=SHORT`);
      assert.equal(counts.status, 200, counts.text);
      assert.ok(counts.body.qualities.SHORT >= 2 && counts.body.qualities.OK >= 1, "each choice counted under the other filters");
      assert.equal((await as("owner").get(`/api/captures?quality=MEH`)).status, 400);
      assert.equal(((await as("other").get(`/api/captures?quality=SHORT`)).body.rows as { device: { deviceId: string } }[]).some((one) => one.device.deviceId === boards.mine), false);
    });
  });

  describe("delete", () => {
    const photo = async (picture: Buffer) => {
      const name = fresh();
      await up(boards.mine, "image", chunk(picture, 0, 1, { seq: name.seq }));
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq, imageBytes: picture.length }), RX);
      const [held] = (await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq));
      assert.ok(held);
      return { held, name };
    };

    it("lets only ADMIN delete a batch for good: rows, boxes, arrivals, a file another capture shares stays", async () => {
      const { held, name } = await photo(PICTURE);
      await photo(PICTURE);
      for (const who of ["engineer", "owner"] as const) {
        const refused = await as(who).post("/api/captures/delete").send({ ids: [held.id] });
        assert.equal(refused.status, 403, `${who} may not delete`);
      }
      assert.ok(await db.capture.findUnique({ where: { id: held.id } }), "a refused delete keeps the capture");
      const res = await as("admin").post("/api/captures/delete").send({ ids: [held.id, randomUUID()] });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { deleted: 1 });
      assert.equal(await db.capture.findUnique({ where: { id: held.id } }), null);
      assert.equal(await db.detection.count({ where: { captureId: held.id } }), 0);
      assert.equal(await db.captureArrival.count({ where: { deviceId: boards.mine, boot: 7n, captureSeq: BigInt(name.seq) } }), 0);
      assert.ok(objects.has(`captures/${held.imageKey}`), "the same picture kept by another capture keeps its file");
      const row = await db.auditLog.findFirst({ where: { action: "capture.delete", subjectId: held.id } });
      assert.deepEqual((row?.meta as { ids: string[] } | undefined)?.ids, [held.id]);
      assert.ok(feeds.some((one) => one.feed === "capture" && one.deviceId === boards.mine));
    });

    it("removes the file of a picture no capture holds any more", async () => {
      const only = randomBytes(PICTURE.length);
      const { held } = await photo(only);
      assert.ok(objects.has(`captures/${held.imageKey}`));
      const res = await as("admin").post("/api/captures/delete").send({ ids: [held.id] });
      assert.deepEqual(res.body, { deleted: 1 });
      assert.ok(!objects.has(`captures/${held.imageKey}`));
    });
  });

  describe("negative controls", () => {
    it("acks nothing and stores no capture when a chunk fails its crc32, so the board sends it again", async () => {
      const name = fresh();
      const [first, second] = chunksOf(PICTURE, [400, 368], { seq: name.seq });
      assert.ok(first && second);
      const broken = Buffer.from(second);
      broken.writeUInt32LE((broken.readUInt32LE(24) ^ 1) >>> 0, 24);
      assert.equal(await up(boards.mine, "image", first), true);
      assert.equal(await up(boards.mine, "image", broken), true, "a refused chunk is not left to the broker");
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq }), RX);
      assert.ok(!acked(boards.mine).includes(`7/${name.seq}`));
      assert.equal((await capturesOf(boards.mine)).filter((one) => one.captureSeq === BigInt(name.seq)).length, 0);
      assert.equal(await db.captureArrival.count({ where: { deviceId: boards.mine, captureSeq: BigInt(name.seq), kind: "IMAGE" } }), 0);
      await up(boards.mine, "image", second);
      assert.ok(acked(boards.mine).includes(`7/${name.seq}`), "the chunk sent again whole completes it");
    });

    it("acks nothing for a picture of another size than the record says", async () => {
      const name = fresh();
      await up(boards.mine, "image", chunk(PICTURE, 0, 1, { seq: name.seq }));
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq, imageBytes: PICTURE.length + 1 }), RX);
      assert.ok(!acked(boards.mine).includes(`7/${name.seq}`));
    });

    it("refuses a record naming another board, and keeps nothing of a board nobody took in", async () => {
      const name = fresh();
      await up(boards.mine, "record", recordOf(boards.others, { captureSeq: name.seq, imageBytes: 0 }), RX);
      assert.equal(await db.captureArrival.count({ where: { deviceId: boards.mine, captureSeq: BigInt(name.seq) } }), 0);
      await up(boards.waiting, "image", chunk(PICTURE, 0, 1, { seq: name.seq }));
      await up(boards.waiting, "record", recordOf(boards.waiting, { captureSeq: name.seq }), RX);
      assert.deepEqual(acked(boards.waiting), []);
      assert.equal(await db.capture.count({ where: { deviceId: boards.waiting } }), 0);
      assert.equal(await db.captureArrival.count({ where: { deviceId: boards.waiting } }), 0);
    });

    it("answers another owner's capture as missing, and leaves it out of the list, the counts and the search", async () => {
      const name = fresh();
      await up(boards.others, "image", chunk(PICTURE, 0, 1, { seq: name.seq }));
      await up(boards.others, "record", recordOf(boards.others, { captureSeq: name.seq }), RX);
      const [theirs] = await capturesOf(boards.others);
      assert.ok(theirs);
      const foreign = await as("owner").get(`/api/captures/${theirs.id}`);
      assert.equal(foreign.status, 404);
      assert.equal(foreign.body.message, "CAPTURE_NOT_FOUND");
      assert.equal((await as("other").get(`/api/captures/${theirs.id}`)).status, 200);
      assert.equal((await as("engineer").get(`/api/captures/${theirs.id}`)).status, 200);
      const listed = await as("owner").get(`/api/captures?deviceId=${boards.others}`);
      assert.equal(listed.status, 200);
      assert.equal(listed.body.total, 0);
      const counts = await as("owner").get("/api/captures/counts");
      assert.ok(!counts.body.devices.some((one: { deviceId: string }) => one.deviceId === boards.others));
      const found = await as("owner").get(`/api/search?q=${boards.others}`);
      assert.ok(!found.body.hits.some((hit: { id: string }) => hit.id === theirs.id));
    });

    it("opens a file only through an unbroken, unexpired link", async () => {
      const [mine] = await capturesOf(boards.mine);
      assert.ok(mine);
      const view = await as("owner").get(`/api/captures/${mine.id}`);
      const link = view.body.imageLink as string;
      const forged = link.replace(/sig=([^&]+)/, (_, sig: string) => `sig=${sig.slice(1)}A`);
      assert.equal((await request(app.getHttpServer()).get(`/api${forged}`)).status, 404);
      const stale = link.replace(/exp=\d+/, "exp=1000");
      assert.equal((await request(app.getHttpServer()).get(`/api${stale}`)).status, 404);
      const other = await capturesOf(boards.others);
      const moved = link.replace(mine.id, other[0]?.id ?? "");
      assert.equal((await request(app.getHttpServer()).get(`/api${moved}`)).status, 404, "a link opens only its own capture");
    });
  });

  describe("pages", () => {
    it("lists the owner's captures newest first with signed links that serve the picture, a byte range, and the note", async () => {
      const page = await as("owner").get(`/api/captures?deviceId=${boards.mine}&take=2`);
      assert.equal(page.status, 200, page.text);
      assert.equal(page.body.rows.length, 2);
      assert.ok(page.body.next);
      const times = page.body.rows.map((row: { listedAt: string }) => row.listedAt);
      assert.deepEqual([...times].sort().reverse(), times);
      const rest = await as("owner").get(`/api/captures?deviceId=${boards.mine}&take=200&cursor=${page.body.next}`);
      assert.equal(rest.body.rows.length + 2, page.body.total);
      assert.equal(rest.body.next, null, "no next page once every capture is shown");
      const exact = await as("owner").get(`/api/captures?deviceId=${boards.mine}&take=${page.body.total}`);
      assert.deepEqual([exact.body.rows.length, exact.body.next], [page.body.total, null], "a page holding the last capture has no next");
      const withPicture = [...page.body.rows, ...rest.body.rows].find((row: { imageLink: string | null }) => row.imageLink);
      const whole = await request(app.getHttpServer()).get(`/api${withPicture.imageLink}`).buffer(true).parse(binary);
      assert.equal(whole.status, 200);
      assert.equal(whole.headers["content-type"], "image/jpeg");
      assert.match(whole.headers["cache-control"] ?? "", /max-age=\d+/);
      assert.ok(PICTURE.equals(whole.body as Buffer) || Buffer.from(PICTURE).reverse().equals(whole.body as Buffer));
      const part = await request(app.getHttpServer()).get(`/api${withPicture.imageLink}`).set("Range", "bytes=10-19").buffer(true).parse(binary);
      assert.equal(part.status, 206);
      assert.equal(part.headers["content-range"], `bytes 10-19/${PICTURE.length}`);
      assert.equal((part.body as Buffer).length, 10);
      const journal = await as("owner").get(`/api/captures?deviceId=${boards.mine}&mode=JOURNAL`);
      assert.equal(journal.body.total, 1);
      const note = await request(app.getHttpServer()).get(`/api${journal.body.rows[0].noteLink}`).buffer(true).parse(binary);
      assert.equal(note.headers["content-type"], "audio/wav");
      assert.ok(NOTE.equals(note.body as Buffer));
    });

    it("counts each filter's choices under the other filters, the boxes of the set, and boards still sending late", async () => {
      const name = fresh();
      await up(boards.mine, "record", recordOf(boards.mine, { captureSeq: name.seq }), RX);
      const all = await as("owner").get(`/api/captures/counts?deviceId=${boards.mine}`);
      assert.equal(all.status, 200, all.text);
      const listed = await as("owner").get(`/api/captures?deviceId=${boards.mine}`);
      assert.equal(all.body.total, listed.body.total);
      assert.equal(all.body.modes.PHOTO + all.body.modes.JOURNAL, all.body.total);
      const people = await as("owner").get(`/api/captures?deviceId=${boards.mine}&label=person`);
      assert.equal(all.body.labels.person, people.body.total);
      const journal = await as("owner").get(`/api/captures/counts?deviceId=${boards.mine}&mode=JOURNAL`);
      assert.equal(journal.body.total, 1);
      assert.equal(journal.body.boxes, 2);
      assert.equal(journal.body.modes.PHOTO, all.body.modes.PHOTO, "the mode's own counts ignore the mode picked");
      const waiting = all.body.waiting.find((one: { deviceId: string }) => one.deviceId === boards.mine);
      assert.ok(waiting?.count >= 1);
    });

    it("finds a capture by board, by class in English or through the web's Vietnamese labels, by note day, all in scope", async () => {
      const byBoard = await as("owner").get(`/api/captures?search=${encodeURIComponent(`phong khach ${run}`)}`);
      assert.ok(byBoard.body.total > 0);
      const byClass = await as("owner").get(`/api/captures?deviceId=${boards.mine}&search=cup`);
      assert.equal(byClass.body.total, (await as("owner").get(`/api/captures?deviceId=${boards.mine}&label=cup`)).body.total);
      const byLabel = await as("owner").get(`/api/captures?deviceId=${boards.mine}&search=${encodeURIComponent("cốc")}&labels=cup`);
      assert.equal(byLabel.body.total, byClass.body.total);
      const nothing = await as("owner").get(`/api/captures?deviceId=${boards.mine}&search=${encodeURIComponent("cốc")}`);
      assert.equal(nothing.body.total, 0);
      const byDay = await as("owner").get(`/api/captures?deviceId=${boards.mine}&search=11/11/2026`);
      assert.ok(byDay.body.total > 0);
      const hits = await as("owner").get(`/api/search?q=${encodeURIComponent("cốc")}&labels=cup`);
      assert.equal(hits.status, 200, hits.text);
      const capture = hits.body.hits.find((hit: { kind: string }) => hit.kind === "capture");
      assert.ok(capture);
      assert.ok(capture.capture.labels.includes("cup"));
      assert.match(capture.href, /^\/captures\//);
      const refused = await as("owner").get("/api/captures?labels=a%0Ab");
      assert.equal(refused.status, 400);
    });
  });
});
