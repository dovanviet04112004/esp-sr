import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const MINUTE_MS = 60_000;

type Who = "engineer" | "owner" | "other";

describe("board C's sensor series (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const board = `sr-t30a-${run}`;
  const waiting = `sr-t30p-${run}`;
  const users = {} as Record<Who, { id: string; token: string }>;

  const as = (who: Who) => (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`);
  const report = (deviceId: string, minutesAgo: number, body: Record<string, unknown>) =>
    mqtt.ingest(`sr/${deviceId}/up/sensors`, Buffer.from(JSON.stringify({ deviceId, ...body })), false, new Date(Date.now() - minutesAgo * MINUTE_MS));
  const reading = (temp: number, hits: number, fix: boolean, held: Record<string, number> = {}) => ({
    boot: 1,
    uptimeS: hits * 10,
    gps: { hasFix: fix, latE7: 209737850, lonE7: 1058420670, satellites: fix ? 9 : 0, inView: 14, antennaOpen: false, ...held },
    ir: { active: hits % 2 === 1, hits },
    motion: { accelMg: [0, 0, 1000], gyroDpsE1: [0, 0, 0], tempCE1: temp },
    adc: { channelsMv: [1650, 0, 0, 0] },
  });

  before(async () => {
    void validateEnv();
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [["engineer", "ENGINEER"], ["owner", "USER"], ["other", "USER"]] as [Who, Role][]) {
      const email = `${who}-t30-${run}@test.local`;
      const phone = role === "USER" ? `07${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
    await db.device.create({ data: { deviceId: board, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.owner.id } });
    await db.device.create({ data: { deviceId: waiting, status: "PENDING" } });
  });

  after(async () => {
    await db.sensorReading.deleteMany({ where: { deviceId: { in: [board, waiting] } } });
    await db.deviceSnapshot.deleteMany({ where: { deviceId: { in: [board, waiting] } } });
    await db.device.deleteMany({ where: { deviceId: { in: [board, waiting] } } });
    const ids = Object.values(users).map((one) => one.id);
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("keeps each report of a board taken in and reads them back in buckets with the places it had a fix", async () => {
    await report(board, 50, reading(312, 10, true));
    await report(board, 49, reading(318, 13, true));
    await report(board, 20, reading(300, 20, false));
    const res = await as("engineer")(`/api/devices/${board}/sensors?hours=1`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.bucketS, 13, "an hour in 288 buckets");
    const points = res.body.points as { tempC: number; irHits: number; adcMv: number[]; satellites: number }[];
    assert.equal(points.length >= 2, true);
    assert.deepEqual(points.at(-1)?.tempC, 30, "tenths of a degree become degrees");
    assert.equal(points.at(-1)?.adcMv[0], 1650);
    assert.equal((res.body.track as unknown[]).length >= 1, true, "the places with a fix");
    assert.deepEqual(res.body.shots, [], "no capture of the board has a place");
    assert.equal(await db.sensorReading.count({ where: { deviceId: board } }), 3);
  });

  it("keeps nothing of a board not taken in, nor of a report off its schema, and counts the refused one", async () => {
    await report(waiting, 1, reading(250, 1, true));
    assert.equal(await db.sensorReading.count({ where: { deviceId: waiting } }), 0);
    const before = mqtt.refused("sensors");
    await report(board, 1, { gps: { hasFix: "yes" } });
    assert.equal(mqtt.refused("sensors"), before + 1);
    assert.ok(mqtt.refusedAll().some((one) => one.topic === "sensors" && one.count === before + 1), "the health page reads the same count");
    assert.equal(await db.sensorReading.count({ where: { deviceId: board } }), 3);
  });

  it("shows a board's series to its owner and to no other end user", async () => {
    assert.equal((await as("owner")(`/api/devices/${board}/sensors`)).status, 200);
    assert.equal((await as("other")(`/api/devices/${board}/sensors`)).status, 404);
  });

  it("keeps the receiver's speed and how long the board has stood, and refuses a negative hold", async () => {
    await report(board, 5, reading(305, 21, true, { speedCmS: 12, stillS: 600 }));
    await report(board, 4, reading(305, 22, true, { speedCmS: 140 }));
    const rows = await db.sensorReading.findMany({ where: { deviceId: board }, orderBy: { at: "desc" }, take: 2 });
    assert.deepEqual(
      rows.map((row) => [row.speedCmS, row.stillS]),
      [
        [140, null],
        [12, 600],
      ],
      "a report without stillS is a board on the move",
    );
    const before = mqtt.refused("sensors");
    await report(board, 3, reading(305, 23, true, { stillS: -1 }));
    assert.equal(mqtt.refused("sensors"), before + 1);
  });

  it("takes the fused place over the GPS fields when a report carries one, and refuses a place off its schema", async () => {
    const place = {
      hasFix: true,
      latE7: 209737990,
      lonE7: 1058420990,
      accuracyDm: 27,
      source: "FUSED",
      motion: "WALK",
      steps: 412,
      courseDe1: 900,
      courseAccDe1: 50,
      camera: { pitchDe1: -35, rollDe1: 12, azimuthDe1: 915, azimuthAccDe1: 60 },
    };
    await report(board, 2, { ...reading(305, 24, true, { speedCmS: 130 }), place });
    const row = await db.sensorReading.findFirstOrThrow({ where: { deviceId: board }, orderBy: { at: "desc" } });
    assert.deepEqual(
      [row.latE7, row.lonE7, row.accuracyDm, row.placeSource, row.motion, row.steps, row.stillS],
      [209737990, 1058420990, 27, "FUSED", "WALK", 412, null],
      "the fused place, not the GPS fix of the same report",
    );
    const before = mqtt.refused("sensors");
    await report(board, 1, { ...reading(305, 25, true), place: { ...place, source: "GUESS" } });
    assert.equal(mqtt.refused("sensors"), before + 1);
  });
});
