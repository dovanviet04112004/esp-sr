import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import { AllExceptionsFilter } from "../src/common/filters/all-exceptions.filter.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { RedisService } from "../src/database/redis.service.js";
import { HealthController } from "../src/modules/health/health.controller.js";

describe("health (e2e)", () => {
  let app: NestExpressApplication;

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
  });

  after(async () => {
    await app.close();
  });

  it("answers ok without a login while Postgres and Redis are up", async () => {
    const res = await request(app.getHttpServer()).get("/api/health");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: "ok" });
  });

  it("gives up on a Redis that never answers and says so", async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: PrismaService, useValue: { $queryRaw: async () => [{ "?column?": 1 }] } },
        { provide: RedisService, useValue: { client: { ping: () => new Promise(() => {}) } } },
      ],
    }).compile();
    const stalled = moduleRef.createNestApplication();
    stalled.useGlobalFilters(new AllExceptionsFilter());
    await stalled.init();
    const started = Date.now();
    const res = await request(stalled.getHttpServer()).get("/health");
    await stalled.close();
    assert.equal(res.status, 503);
    assert.equal(res.body.message, "DEPENDENCY_DOWN");
    assert.ok(Date.now() - started < 5000, "the probe must stop waiting on its own");
  });

  it("refuses to boot without a database url", () => {
    assert.throws(() => validateEnv({ REDIS_URL: "redis://x" }), /DATABASE_URL/);
  });
});
