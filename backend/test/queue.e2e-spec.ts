import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { QueueEvents, Worker } from "bullmq";
import { Redis } from "ioredis";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { QUEUE_TOKEN, type Queues } from "../src/queue/queue.module.js";
import { QUEUE } from "../src/queue/queues.js";

describe("queues (e2e)", () => {
  let app: NestExpressApplication;
  let queues: Queues;

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    queues = app.get<Queues>(QUEUE_TOKEN);
  });

  after(async () => {
    await app.close();
  });

  it("declares every queue on Redis", () => {
    assert.deepEqual(Object.keys(queues).sort(), Object.values(QUEUE).sort());
  });

  it("carries a job from the api's queue to a worker and back", async () => {
    const queue = queues[QUEUE.notify];
    const marker = randomUUID();
    const connection = new Redis(validateEnv().REDIS_URL, { maxRetriesPerRequest: null });
    // BullMQ never closes a client it was handed, so each one is quit here or the run never exits.
    const listening = connection.duplicate();
    const events = new QueueEvents(queue.name, { connection: listening });
    const worker = new Worker(queue.name, async (job) => `${job.data.marker}:done`, { connection, autorun: true });
    try {
      await events.waitUntilReady();
      const job = await queue.add("deliver", { marker }, { removeOnComplete: true });
      assert.equal(await job.waitUntilFinished(events, 10_000), `${marker}:done`);
    } finally {
      await worker.close();
      await events.close();
      await Promise.all([connection.quit(), listening.quit()]);
    }
  });
});
