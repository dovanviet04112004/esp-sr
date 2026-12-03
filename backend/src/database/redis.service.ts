import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Redis } from "ioredis";

import type { Env } from "../config/env.schema.js";

/** Owns the one Redis client; cache and queues borrow it. */
@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;

  constructor(config: ConfigService<Env, true>) {
    // BullMQ blocks on its own connection and refuses a capped retry.
    this.client = new Redis(config.get("REDIS_URL", { infer: true }), { maxRetriesPerRequest: null });
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit();
  }
}
