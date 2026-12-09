import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { crc32 } from "node:zlib";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import {
  FILE_KINDS,
  TRACK_FLAG_MOVING,
  TRACK_HEADER,
  TRACK_HEADER_BYTES,
  TRACK_MAGIC_U32,
  TRACK_MOTION_LOST,
  TRACK_MOTIONS,
  TRACK_POINT,
  TRACK_POINT_BYTES,
  TRACK_RECORD,
  TRACK_RECORD_BYTES,
  TRACK_SOURCES,
  TRACK_STOP,
  TRACK_STOP_BYTES,
  TRACK_TYPES,
  TRACK_VERSION,
  writeLayout,
} from "../src/common/generated/sensing.js";
import { CHUNK_HEADER_BYTES, CHUNK_MAGIC_U32, CHUNK_VERSION } from "../src/common/generated/vision.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { BoardFilesModule } from "../src/modules/board-files/board-files.module.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const TRACK = Number(Object.entries(FILE_KINDS).find(([, name]) => name === "TRACK")?.[0]);
const ORIGIN = { lat: 209737557, lon: 1058419810 };
// 1e-7 of a degree of latitude is ~1.1 cm, so this many units are 7 m: a walking step of 5 s.
const WALK_STEP_E7 = 630;
const RIDE_STEP_E7 = 6000;
const S = 1000;

type Who = "admin" | "owner" | "other";
type Values = Record<string, number>;

function motion(name: (typeof TRACK_MOTIONS)[number]): number {
  return TRACK_MOTIONS.indexOf(name);
}

/** A TRK file as track.c writes it: its header, then each record behind nav.log's record header. */
function trackFile(boot: number, seq: number, points: Values[], stops: Values[], magic = TRACK_MAGIC_U32): Buffer {
  const bytes = new Uint8Array(
    TRACK_HEADER_BYTES + points.length * (TRACK_RECORD_BYTES + TRACK_POINT_BYTES) + stops.length * (TRACK_RECORD_BYTES + TRACK_STOP_BYTES),
  );
  const view = new DataView(bytes.buffer);
  writeLayout(view, 0, TRACK_HEADER, { magic, version: TRACK_VERSION, header_bytes: TRACK_HEADER_BYTES, boot, file_seq: seq, start_us: 1 });
  let at = TRACK_HEADER_BYTES;
  for (const [type, size, layout, records] of [
    [TRACK_TYPES.point, TRACK_POINT_BYTES, TRACK_POINT, points],
    [TRACK_TYPES.stop, TRACK_STOP_BYTES, TRACK_STOP, stops],
  ] as const) {
    for (const record of records) {
      writeLayout(view, at, TRACK_RECORD, { type, flags: 0, bytes: size });
      writeLayout(view, at + TRACK_RECORD_BYTES, layout, record);
      at += TRACK_RECORD_BYTES + size;
    }
  }
  return Buffer.from(bytes);
}

/** One chunk of a card file on up/file, as net_mqtt_publish_chunks lays it out. */
function chunk(data: Buffer, total: number, boot: number, seq: number): Buffer {
  const header = Buffer.alloc(CHUNK_HEADER_BYTES);
  header.writeUInt32LE(CHUNK_MAGIC_U32, 0);
  header.writeUInt16LE(CHUNK_VERSION, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(1, 8);
  header.writeUInt16LE(TRACK, 10);
  header.writeUInt32LE(boot, 12);
  header.writeUInt32LE(seq, 16);
  header.writeUInt32LE(total, 20);
  header.writeUInt32LE(crc32(data), 24);
  return Buffer.concat([header, data]);
}

describe("the walked track: TRK files, stops that place captures, and the journey (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const boards = { mine: `sr-tk-${run}`, theirs: `sr-tko-${run}` };
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: Record<string, unknown> }[] = [];
  // Two hours ago, on a whole second: a walk, a rest, a ride, then a step the GPS alone placed.
  const base = Math.floor((Date.now() - 2 * 3600 * S) / S) * S;
  const walk = Array.from({ length: 13 }, (_, i) => ({ t: base + i * 5 * S, lat: ORIGIN.lat + i * WALK_STEP_E7 }));
  const restLat = ORIGIN.lat + 12 * WALK_STEP_E7;
  const ride = Array.from({ length: 12 }, (_, i) => ({ t: base + 205 * S + i * 5 * S, lat: restLat + (i + 1) * RIDE_STEP_E7 }));
  const stop = { start: base + 62 * S, end: base + 200 * S, lat: restLat + 100, accuracyDm: 12 };

  const point = (t: number, lat: number, kind: number, moving: boolean, source = "FUSED"): Values => ({
    t_us: t * S,
    utc_ms: t,
    lat_e7: lat,
    lon_e7: ORIGIN.lon,
    accuracy_dm: 30,
    alt_dm: 170,
    steps: 0,
    motion: kind,
    source: TRACK_SOURCES.indexOf(source as (typeof TRACK_SOURCES)[number]),
    flags: moving ? TRACK_FLAG_MOVING : 0,
  });
  const points = [
    ...walk.map((one) => point(one.t, one.lat, motion("WALK"), true)),
    ...[65, 125, 185].map((s) => point(base + s * S, restLat, motion("STILL"), false)),
    ...ride.map((one) => point(one.t, one.lat, motion("RIDE"), true)),
    point(base + 270 * S, restLat + 13 * RIDE_STEP_E7, TRACK_MOTION_LOST, true, "GPS"),
    // Out of the keep window and off the globe: the api keeps neither.
    point(Date.UTC(2001, 0, 1), ORIGIN.lat, motion("WALK"), true),
    point(base + 280 * S, 1_000_000_000, motion("WALK"), true),
  ];
  const stops = [{ start_utc_ms: stop.start, end_utc_ms: stop.end, lat_e7: stop.lat, lon_e7: ORIGIN.lon, accuracy_dm: stop.accuracyDm }];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const send = (deviceId: string, file: Buffer, boot: number, seq: number) =>
    mqtt.ingest(`sr/${deviceId}/up/file`, chunk(file, file.length, boot, seq), false, new Date());

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    mqtt.send = async (topic, deviceId, payload) => {
      sent.push({ topic, deviceId, payload: payload as Record<string, unknown> });
    };
    // A store in memory: the suite never writes the live MinIO.
    const minio = app.select(BoardFilesModule).get(MinioService, { strict: true });
    minio.store = async () => undefined;
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { admin: "ADMIN", owner: "USER", other: "USER" };
    for (const [who, role] of Object.entries(roles) as [Who, Role][]) {
      const email = `${who}-tk-${run}@test.local`;
      const phone = role === "USER" ? `09${String(randomInt(1e8)).padStart(8, "0")}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    await db.device.createMany({
      data: [
        { deviceId: boards.mine, status: "ACTIVE", online: true, ownerId: users.owner.id, board: "C", features: ["camera", "sensors"] },
        { deviceId: boards.theirs, status: "ACTIVE", online: true, ownerId: users.other.id, board: "C", features: ["camera", "sensors"] },
      ],
    });
    // Two captures held before the track came: one in the rest, placed worse than the stop, one on the walk.
    const capture = (seq: number, at: number, accuracyDm: number) => ({
      deviceId: boards.mine,
      ownerId: users.owner.id,
      boot: 401n,
      captureSeq: BigInt(seq),
      uptimeMs: BigInt(seq * 1000),
      mode: "PHOTO" as const,
      takenAt: new Date(at),
      clock: "BOARD" as const,
      listedAt: new Date(at),
      late: false,
      imageBytes: 1,
      noteBytes: 0,
      noteMs: 0,
      noteDropped: 0,
      receivedAt: new Date(),
      latE7: ORIGIN.lat,
      lonE7: ORIGIN.lon,
      placeAccuracyDm: accuracyDm,
    });
    await db.capture.createMany({ data: [capture(1, base + 100 * S, 40), capture(2, base + 30 * S, 20)] });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.device.deleteMany({ where: { deviceId: { in: Object.values(boards) } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: Object.values(boards) } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("keeps a track file's points and stops, refusing the stale and the off-globe ones, and acks it", async () => {
    assert.equal(await send(boards.mine, trackFile(401, 1, points, stops), 401, 1), true);
    const rows = await db.trackPoint.findMany({ where: { deviceId: boards.mine }, orderBy: { at: "asc" } });
    assert.equal(rows.filter((one) => one.kind === "POINT").length, points.length - 2);
    const held = rows.find((one) => one.kind === "STOP");
    assert.deepEqual([held?.stillFrom?.getTime(), held?.stillTo?.getTime(), held?.latE7, held?.accuracyDm], [stop.start, stop.end, stop.lat, 12]);
    const lost = rows.find((one) => one.source === "GPS");
    assert.deepEqual([lost?.motion, lost?.moving, lost?.ownerId], [null, true, users.owner.id]);
    assert.deepEqual(
      sent.filter((one) => one.topic === "ack" && one.deviceId === boards.mine).map((one) => one.payload),
      [{ boot: 401, kind: "TRACK", fileSeq: 1 }],
    );
  });

  it("moves a capture of the rest to the stop's averaged place and leaves one placed better alone", async () => {
    const shots = await db.capture.findMany({ where: { deviceId: boards.mine }, orderBy: { captureSeq: "asc" } });
    assert.deepEqual(
      shots.map((one) => [one.latE7, one.placeAccuracyDm]),
      [
        [stop.lat, stop.accuracyDm],
        [ORIGIN.lat, 20],
      ],
    );
  });

  it("holds the same file sent again once, and keeps nothing of a file that is not a track", async () => {
    const before = await db.trackPoint.count({ where: { deviceId: boards.mine } });
    await send(boards.mine, trackFile(401, 1, points, stops), 401, 1);
    await send(boards.mine, trackFile(401, 2, points.slice(0, 3), [], 0x12345678), 401, 2);
    assert.equal(await db.trackPoint.count({ where: { deviceId: boards.mine } }), before);
  });

  it("answers the owner's journey newest first: a GPS-only move, the ride, the stop with its own times, the walk", async () => {
    const res = await as("owner").get(`/api/devices/${boards.mine}/journey?hours=24`).expect(200);
    const legs = res.body.legs as { kind: string; from: string; to: string; metres: number; captures: number; accuracyDm: number | null; link: string }[];
    assert.deepEqual(
      legs.map((one) => one.kind),
      ["MOVE", "RIDE", "STOP", "WALK"],
    );
    const [, rideLeg, stopLeg, walkLeg] = legs;
    assert.deepEqual([stopLeg?.from, stopLeg?.to], [new Date(stop.start).toISOString(), new Date(stop.end).toISOString()]);
    assert.deepEqual([stopLeg?.accuracyDm, stopLeg?.captures, walkLeg?.captures], [12, 1, 1]);
    assert.ok(stopLeg?.link.startsWith("https://www.google.com/maps/search/?api=1&query="));
    assert.ok(Math.abs((walkLeg?.metres ?? 0) - 84) <= 2, `walk ${walkLeg?.metres} m`);
    const walkLink = new URL(walkLeg?.link ?? "");
    assert.equal(walkLink.searchParams.get("travelmode"), "walking");
    assert.ok((walkLink.searchParams.get("waypoints") ?? "").split("|").length <= 8);
    assert.equal(new URL(rideLeg?.link ?? "").searchParams.get("travelmode"), "driving");
  });

  it("refuses the journey of another user's board as if it did not exist", async () => {
    await as("other").get(`/api/devices/${boards.mine}/journey`).expect(404);
    const res = await as("admin").get(`/api/devices/${boards.mine}/journey`).expect(200);
    assert.equal(res.body.legs.length, 4);
  });
});
