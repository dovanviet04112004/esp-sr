import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { Queue, QueueEvents, Worker } from "bullmq";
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

  it("carries a job on the api's Redis and prefix to a worker and back", async () => {
    const prefix = queues[QUEUE.notify].opts.prefix;
    const marker = randomUUID();
    const connection = new Redis(validateEnv().REDIS_URL, { maxRetriesPerRequest: null });
    // BullMQ never closes a client it was handed, so each one is quit here or the run never exits.
    const listening = connection.duplicate();
    // The api's own workers take every job of its queues, so the probe has a queue of its own on the same settings.
    const probe = new Queue(`probe-${marker}`, { connection, prefix });
    const events = new QueueEvents(probe.name, { connection: listening, prefix });
    const worker = new Worker(probe.name, async (job) => `${job.data.marker}:done`, { connection, prefix, autorun: true });
    try {
      await events.waitUntilReady();
      const job = await probe.add("deliver", { marker }, { removeOnComplete: true });
      assert.equal(await job.waitUntilFinished(events, 10_000), `${marker}:done`);
    } finally {
      await worker.close();
      await events.close();
      await probe.obliterate({ force: true });
      await probe.close();
      await Promise.all([connection.quit(), listening.quit()]);
    }
  });
});
