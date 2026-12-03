import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Redis } from "ioredis";

import type { Env } from "../config/env.schema.js";

// Redis queues commands while it is down, so a command a request can skip gets this long and no longer.
const QUICK_WAIT_MS = 500;

/** Owns the one Redis client; cache, queues and the sign-in guards borrow it. */
@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;

  constructor(config: ConfigService<Env, true>) {
    // BullMQ blocks on its own connection and refuses a capped retry.
    this.client = new Redis(config.get("REDIS_URL", { infer: true }), { maxRetriesPerRequest: null });
  }

  /** Run commands that may be skipped: null when Redis is away, slow or failing. */
  async quick<T>(commands: (client: Redis) => Promise<T>): Promise<T | null> {
    if (this.client.status !== "ready") {
      return null;
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), QUICK_WAIT_MS);
    });
    try {
      return await Promise.race([commands(this.client), late]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit();
  }
}
