import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PartitionsService } from "../src/database/partitions.service.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import type { TableKeepView } from "../src/modules/system/dto/system.dto.js";
import { QUEUE_TOKEN, type Queues } from "../src/queue/queue.module.js";
import { QUEUE } from "../src/queue/queues.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const MS_PER_DAY = 86_400_000;
const WAIT_MS = 5000;
const POLL_MS = 100;

function part(table: string, at: Date): string {
  return `${table}_p${at.getUTCFullYear()}${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}

function utc(at: Date): string {
  return at.toISOString().replace("T", " ").replace("Z", "");
}

describe("the growing tables split by month and kept (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let partitions: PartitionsService;
  const run = randomUUID().slice(0, 8);
  const board = `sr-t32-${run}`;
  const made: string[] = [];
  let admin = { id: "", token: "" };

  const exists = async (name: string) =>
    (await db.$queryRaw<{ held: boolean }[]>`SELECT to_regclass(format('%I', ${name}::TEXT)) IS NOT NULL AS held`)[0].held;
  const tables = async (): Promise<TableKeepView[]> =>
    (await request(app.getHttpServer()).get("/api/system/health").set("Authorization", `Bearer ${admin.token}`)).body.storage.tables;

  before(async () => {
    void validateEnv();
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    partitions = app.get(PartitionsService);
    const email = `admin-t32-${run}@test.local`;
    const user = await db.user.create({ data: { email, name: `admin ${run}`, role: "ADMIN", passwordHash: await hashPassword(PASSWORD) } });
    const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
    admin = { id: user.id, token: login.body.accessToken as string };
    await db.device.create({ data: { deviceId: board, status: "ACTIVE", online: false, chip: "esp32s3", board: "C" } });
  });

  after(async () => {
    await db.device.deleteMany({ where: { deviceId: board } });
    for (const name of made) {
      const [left] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${name}"`).catch(() => [{ n: 1n }]);
      if (left.n === 0n) {
        await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "${name}"`);
      }
    }
    await db.auditLog.deleteMany({ where: { actorId: admin.id } });
    await db.user.deleteMany({ where: { id: admin.id } });
    await app.close();
  });

  it("makes this month's and next month's partitions of every growing table, and keeps the job scheduled", async () => {
    await partitions.keep();
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    for (const table of ["Telemetry", "DeviceEvent", "SensorReading", "TrackPoint"]) {
      assert.equal(await exists(part(table, now)), true, `${table} holds this month`);
      assert.equal(await exists(part(table, next)), true, `${table} holds next month`);
    }
    const shown = await tables();
    assert.deepEqual(shown.map((one) => one.table).sort(), ["DeviceEvent", "SensorReading", "Telemetry", "TrackPoint"]);
    assert.ok(shown.every((one) => one.nextMonth && one.months >= 2 && one.keepDays >= 1));
    const queue = app.get<Queues>(QUEUE_TOKEN)[QUEUE.keep];
    let scheduled = await queue.getJobScheduler("keep");
    for (let waited = 0; !scheduled && waited < WAIT_MS; waited += POLL_MS) {
      await sleep(POLL_MS);
      scheduled = await queue.getJobScheduler("keep");
    }
    assert.ok(scheduled, "the repeat job is in Redis");
  });

  it("drops whole expired months and the expired rows across the mark, and keeps the rows within it", async () => {
    const keepDays = (await partitions.state()).find((one) => one.table === "SensorReading")?.keepDays ?? 0;
    const now = new Date();
    const old = new Date(now.getTime() - (keepDays + 60) * MS_PER_DAY);
    const across = new Date(now.getTime() - (keepDays + 1) * MS_PER_DAY);
    const within = new Date(now.getTime() - (keepDays - 1) * MS_PER_DAY);
    for (const at of [old, across, within]) {
      const [row] = await db.$queryRaw<{ made: boolean }[]>`SELECT ensure_month_partition('SensorReading', ${utc(at)}::timestamp(3)) AS made`;
      if (row.made) {
        made.push(part("SensorReading", at));
      }
    }
    for (const at of [old, across, within]) {
      await db.sensorReading.create({ data: { deviceId: board, at, accelMg: [], gyroDpsE1: [], adcMv: [] } });
    }
    const kept = await partitions.keep(now);
    const sensors = kept.find((one) => one.table === "SensorReading");
    assert.ok(sensors && sensors.dropped >= 1 && sensors.deleted >= 1);
    assert.equal(await exists(part("SensorReading", old)), false, "a month that ended before the mark goes whole");
    const left = await db.sensorReading.findMany({ where: { deviceId: board }, select: { at: true } });
    assert.deepEqual(
      left.map((one) => one.at.getTime()),
      [within.getTime()],
      "the row past the mark in a month still held is deleted, the row within it stays",
    );
  });

  it("turns the health check red when next month's partition is missing, until the job makes it again", async () => {
    const now = new Date();
    const next = part("Telemetry", new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)));
    const [rows] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${next}"`);
    assert.equal(rows.n, 0n, "next month holds nothing yet");
    await db.$executeRawUnsafe(`DROP TABLE "${next}"`);
    assert.equal((await tables()).find((one) => one.table === "Telemetry")?.nextMonth, false);
    await partitions.keep(now);
    assert.equal((await tables()).find((one) => one.table === "Telemetry")?.nextMonth, true);
    assert.equal(await exists(next), true);
  });
});
