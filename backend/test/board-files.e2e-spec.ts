import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import { CHUNK_HEADER_BYTES, CHUNK_MAGIC_U32, CHUNK_VERSION } from "../src/common/generated/vision.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { BoardFilesModule } from "../src/modules/board-files/board-files.module.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const NAV = 1;
const LOG = Buffer.from(Array.from({ length: 900 }, (_, at) => (at * 13) % 256));

type Who = "admin" | "engineer" | "owner";

/** One chunk of a card file on up/file, as net_mqtt_publish_chunks lays it out. */
function chunk(data: Buffer, index: number, count: number, total: number, flags: number, boot: number, seq: number): Buffer {
  const header = Buffer.alloc(CHUNK_HEADER_BYTES);
  header.writeUInt32LE(CHUNK_MAGIC_U32, 0);
  header.writeUInt16LE(CHUNK_VERSION, 4);
  header.writeUInt16LE(index, 6);
  header.writeUInt16LE(count, 8);
  header.writeUInt16LE(flags, 10);
  header.writeUInt32LE(boot, 12);
  header.writeUInt32LE(seq, 16);
  header.writeUInt32LE(total, 20);
  header.writeUInt32LE(crc32(data), 24);
  return Buffer.concat([header, data]);
}

function chunksOf(file: Buffer, sizes: number[], flags: number, boot: number, seq: number): Buffer[] {
  let at = 0;
  return sizes.map((size, index) => {
    const part = file.subarray(at, at + size);
    at += size;
    return chunk(part, index, sizes.length, file.length, flags, boot, seq);
  });
}

function binary(res: request.Response, done: (error: Error | null, body: Buffer) => void): void {
  const parts: Buffer[] = [];
  res.on("data", (part: Buffer) => parts.push(part));
  res.on("end", () => done(null, Buffer.concat(parts)));
}

describe("card files over up/file and the raw positioning log (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const boards = { mine: `sr-bf-${run}`, waiting: `sr-bfw-${run}`, offline: `sr-bfo-${run}` };
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: Record<string, unknown> }[] = [];
  const objects = new Map<string, Buffer>();

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const up = (deviceId: string, body: Buffer) => mqtt.ingest(`sr/${deviceId}/up/file`, body, false, new Date());
  const acksOf = (deviceId: string) => sent.filter((one) => one.topic === "ack" && one.deviceId === deviceId).map((one) => one.payload);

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
    minio.store = async (bucket, key, bytes) => {
      objects.set(`${bucket}/${key}`, Buffer.from(bytes));
    };
    minio.read = async (bucket, key) => {
      const held = objects.get(`${bucket}/${key}`);
      return held ? Readable.from([held]) : null;
    };
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { admin: "ADMIN", engineer: "ENGINEER", owner: "USER" };
    for (const [who, role] of Object.entries(roles) as [Who, Role][]) {
      const email = `${who}-bf-${run}@test.local`;
      const phone = role === "USER" ? `09${String(randomInt(1e8)).padStart(8, "0")}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    await db.device.createMany({
      data: [
        { deviceId: boards.mine, status: "ACTIVE", online: true, ownerId: users.owner.id, board: "C", features: ["camera", "sensors"] },
        { deviceId: boards.waiting, status: "PENDING", online: true, board: "C", features: ["camera", "sensors"] },
        { deviceId: boards.offline, status: "ACTIVE", online: false, board: "C", features: ["camera", "sensors"] },
      ],
    });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.device.deleteMany({ where: { deviceId: { in: Object.values(boards) } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: Object.values(boards) } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("keeps a whole file whose chunks came in any order and acks it with its kind and fileSeq", async () => {
    const [first, second, third] = chunksOf(LOG, [400, 400, 100], NAV, 343, 1);
    for (const body of [third, first, second]) {
      assert.equal(await up(boards.mine, body), true);
    }
    const rows = await db.boardFile.findMany({ where: { deviceId: boards.mine } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "NAV");
    assert.equal(rows[0].bytes, LOG.length);
    assert.equal(rows[0].ownerId, users.owner.id);
    assert.deepEqual(objects.get(`boardfiles/${rows[0].objectKey}`), LOG);
    assert.deepEqual(acksOf(boards.mine), [{ boot: 343, kind: "NAV", fileSeq: 1 }]);
  });

  it("acks the same file sent again without a second row", async () => {
    for (const body of chunksOf(LOG, [900], NAV, 343, 1)) {
      await up(boards.mine, body);
    }
    assert.equal(await db.boardFile.count({ where: { deviceId: boards.mine } }), 1);
    assert.equal(acksOf(boards.mine).length, 2);
  });

  it("neither keeps nor acks a file of an unknown kind, or one from a board not taken in", async () => {
    for (const body of chunksOf(LOG.subarray(0, 50), [50], 9, 343, 2)) {
      await up(boards.mine, body);
    }
    for (const body of chunksOf(LOG, [900], NAV, 5, 1)) {
      await up(boards.waiting, body);
    }
    assert.equal(await db.boardFile.count({ where: { deviceId: boards.mine } }), 1);
    assert.equal(acksOf(boards.mine).length, 2);
    assert.equal(await db.boardFile.count({ where: { deviceId: boards.waiting } }), 0);
    assert.deepEqual(acksOf(boards.waiting), []);
  });

  it("lists a board's files for staff with a link that downloads the bytes, and nothing for a user", async () => {
    const page = await as("engineer").get(`/api/devices/${boards.mine}/files?kind=NAV`).expect(200);
    assert.equal(page.body.total, 1);
    assert.equal(page.body.rows[0].boot, 343);
    const link = page.body.rows[0].link as string;
    const file = await request(app.getHttpServer()).get(link).buffer(true).parse(binary).expect(200);
    assert.deepEqual(file.body, LOG);
    assert.match(String(file.headers["content-disposition"]), /attachment; filename=".+_B343_000001\.nav"/);
    await request(app.getHttpServer()).get(link.replace(/sig=[^&]+/, "sig=AAAA")).expect(404);
    await as("owner").get(`/api/devices/${boards.mine}/files`).expect(403);
    await as("engineer").get(`/api/devices/sr-none-${run}/files`).expect(404);
  });

  it("orders the raw log in seconds for staff, refuses a user, an offline board and too many minutes", async () => {
    await as("engineer").post(`/api/devices/${boards.mine}/nav-log`).send({ minutes: 30 }).expect(202);
    const cmd = sent.find((one) => one.topic === "cmd" && one.deviceId === boards.mine);
    assert.deepEqual(cmd?.payload, { op: "NAV_LOG", navLogS: 1800 });
    await as("admin").post(`/api/devices/${boards.mine}/nav-log`).send({ minutes: 0 }).expect(202);
    assert.equal(await db.auditLog.count({ where: { subjectId: boards.mine, action: "device.nav_log" } }), 2);
    await as("owner").post(`/api/devices/${boards.mine}/nav-log`).send({ minutes: 5 }).expect(403);
    const offline = await as("engineer").post(`/api/devices/${boards.offline}/nav-log`).send({ minutes: 5 }).expect(409);
    assert.equal(offline.body.message, "DEVICE_OFFLINE");
    await as("engineer").post(`/api/devices/${boards.mine}/nav-log`).send({ minutes: 121 }).expect(400);
  });
});
