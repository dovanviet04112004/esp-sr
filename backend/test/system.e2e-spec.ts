import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import { validateEnv, type Env } from "../src/config/env.schema.js";
import { PartitionsService } from "../src/database/partitions.service.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { RedisService } from "../src/database/redis.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { DevicesService } from "../src/modules/devices/devices.service.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";
import { SERVICE_STATES, SERVICES, type SystemHealthView } from "../src/modules/system/dto/system.dto.js";
import { SystemService } from "../src/modules/system/system.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const MS_PER_HOUR = 3_600_000;

type Who = "admin" | "engineer" | "user";

describe("the Sức khoẻ page of the system section (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let env: Env;
  const run = randomUUID().slice(0, 8);
  const users = {} as Record<Who, { id: string; token: string }>;
  const workers = { live: `t21-live-${run}`, lost: `t21-lost-${run}` };

  const health = (who: Who) => request(app.getHttpServer()).get("/api/system/health").set("Authorization", `Bearer ${users[who].token}`);

  before(async () => {
    env = validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [["admin", "ADMIN"], ["engineer", "ENGINEER"], ["user", "USER"]] as [Who, Role][]) {
      const email = `${who}-t21-${run}@test.local`;
      const phone = role === "USER" ? `09${String(randomInt(1e8)).padStart(8, "0")}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    await db.worker.createMany({
      data: [
        { name: workers.live, gpu: true, commit: "abc", goals: [], beatAt: new Date() },
        { name: workers.lost, gpu: false, commit: "abc", goals: [], beatAt: new Date(Date.now() - MS_PER_HOUR) },
      ],
    });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.worker.deleteMany({ where: { name: { in: Object.values(workers) } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("answers ADMIN with every service, the job queue, the disk and the boards", async () => {
    const res = await health("admin");
    assert.equal(res.status, 200, res.text);
    const body = res.body as SystemHealthView;
    assert.deepEqual(body.services.map((one) => one.name), [...SERVICES]);
    for (const one of body.services) {
      assert.ok(SERVICE_STATES.includes(one.state), one.state);
      assert.equal(typeof one.latencyMs === "number", one.state === "UP" && one.name !== "mqtt", `${one.name} latency`);
    }
    const state = Object.fromEntries(body.services.map((one) => [one.name, one.state]));
    assert.equal(state.postgres, "UP");
    assert.equal(state.redis, "UP");
    if (!env.MINIO_URL) {
      assert.equal(state.minio, "OFF");
    }
    if (!env.MQTT_URL) {
      assert.equal(state.mqtt, "OFF", "a bridge left unset is off, not down");
    }
    assert.equal(body.workerLostS, env.WORKER_LOST_SECONDS);
    const queue = body.queue;
    assert.ok(queue);
    for (const count of [queue.waiting, queue.queued, queue.queuedGpu, queue.running]) {
      assert.ok(Number.isInteger(count) && count >= 0, String(count));
    }
    assert.ok(queue.queuedGpu <= queue.queued);
    const storage = body.storage;
    assert.ok((storage.databaseBytes ?? 0) > 0, "Postgres says how big it is");
    assert.equal(storage.diskFreeMinPct, env.DISK_FREE_MIN_PCT);
    assert.equal(storage.diskTotalBytes === null, storage.diskFreeBytes === null);
    if (storage.diskTotalBytes !== null && storage.diskFreeBytes !== null) {
      assert.ok(storage.diskFreeBytes <= storage.diskTotalBytes);
    }
    const boards = body.boards;
    assert.ok(boards);
    assert.equal(boards.online + boards.offline + boards.pending, boards.all);
  });

  it("shows a worker that beats as live and one silent past WORKER_LOST_SECONDS as lost", async () => {
    const body = (await health("admin")).body as SystemHealthView;
    const mine = (body.workers ?? []).filter((one) => Object.values(workers).includes(one.name));
    assert.deepEqual(
      mine.map(({ name, gpu, commit, live }) => ({ name, gpu, commit, live })),
      [
        { name: workers.live, gpu: true, commit: "abc", live: true },
        { name: workers.lost, gpu: false, commit: "abc", live: false },
      ],
      "the latest beat comes first",
    );
  });

  it("keeps the page to ADMIN", async () => {
    for (const who of ["engineer", "user"] as const) {
      const res = await health(who);
      assert.equal(res.status, 403, who);
      assert.equal(res.body.message, "FORBIDDEN_ROLE");
    }
    assert.equal((await request(app.getHttpServer()).get("/api/system/health")).status, 401);
  });

  it("says DOWN for a Redis that never answers, still answers, and leaves out jobs of a silent machine", async () => {
    const queued = [
      { status: "QUEUED", gpu: true, _count: { _all: 2 } },
      { status: "QUEUED", gpu: false, _count: { _all: 1 } },
      { status: "WAITING", gpu: false, _count: { _all: 1 } },
      { status: "RUNNING", gpu: true, _count: { _all: 3 } },
      { status: "CANCELLING", gpu: false, _count: { _all: 1 } },
    ];
    const config: Record<string, unknown> = { WORKER_LOST_SECONDS: 120, DISK_FREE_MIN_PCT: 10, MQTT_URL: "mqtt://broker:1883" };
    const moduleRef = await Test.createTestingModule({
      providers: [
        SystemService,
        {
          provide: PrismaService,
          useValue: {
            $queryRaw: async (sql: TemplateStringsArray) => (sql.join("").includes("pg_database_size") ? [{ bytes: 4096n }] : [{ one: 1 }]),
            worker: { findMany: async () => [] },
            job: { groupBy: async () => queued, count: async () => 2 },
          },
        },
        { provide: RedisService, useValue: { quick: () => new Promise(() => {}) } },
        { provide: MqttService, useValue: { connected: false, refusedAll: () => [] } },
        { provide: DevicesService, useValue: { counts: async () => ({ all: 0, online: 0, offline: 0, pending: 0, chips: { esp32s3: 0, esp32s31: 0 } }) } },
        { provide: PartitionsService, useValue: { state: async () => [] } },
        { provide: JwtService, useValue: new JwtService() },
        { provide: ConfigService, useValue: { get: (key: string) => config[key] } },
      ],
    }).compile();
    const started = Date.now();
    const body = await moduleRef.get(SystemService).health({ userId: "admin", role: "ADMIN", sessionId: "s" });
    assert.ok(Date.now() - started < 5000, "the probe must stop waiting on its own");
    assert.deepEqual(
      body.services.map(({ name, state }) => [name, state]),
      [["postgres", "UP"], ["redis", "DOWN"], ["minio", "OFF"], ["mqtt", "DOWN"]],
    );
    assert.equal(body.services[1]?.latencyMs, null);
    assert.deepEqual(body.queue, { waiting: 1, queued: 3, queuedGpu: 2, running: 2 }, "two of four live jobs belong to a silent machine");
    assert.equal(body.storage.databaseBytes, 4096);
    assert.equal(body.storage.diskTotalBytes, null, "no MINIO_URL, no disk figures");
    assert.deepEqual(body.storage.tables, []);
  });
});
