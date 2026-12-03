import { Global, Module } from "@nestjs/common";
import { Queue } from "bullmq";

import { RedisService } from "../database/redis.service.js";
import { QUEUE, type QueueName } from "./queues.js";

export const QUEUE_TOKEN = "BULLMQ_QUEUES";

export type Queues = Record<QueueName, Queue>;

/** BullMQ queues on the one Redis connection of RedisService (KEHOACH 10.2). */
@Global()
@Module({
  providers: [
    {
      provide: QUEUE_TOKEN,
      inject: [RedisService],
      useFactory: (redis: RedisService): Queues => {
        // Retries back off, since what a job waits on is usually back a moment later.
        const defaults = {
          attempts: 3,
          backoff: { type: "exponential" as const, delay: 1000 },
          removeOnComplete: 100,
          removeOnFail: 500,
        };
        const make = (name: QueueName): Queue => new Queue(name, { connection: redis.client, defaultJobOptions: defaults });
        return { [QUEUE.notify]: make(QUEUE.notify), [QUEUE.rules]: make(QUEUE.rules) };
      },
    },
  ],
  exports: [QUEUE_TOKEN],
})
export class QueueModule {}
