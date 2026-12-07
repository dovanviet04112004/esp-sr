import { createHash } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { Redis } from "ioredis";

import type { Env } from "../../config/env.schema.js";
import { RedisService } from "../../database/redis.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { ACCOUNT_LOCKED, AUTH_KEYS, type AccountLocked } from "./auth.types.js";

const SECONDS_PER_MINUTE = 60;

// Keyed by the sign-in name typed, known or not, so a lock tells nobody which accounts exist (KEHOACH 10.14).
function hashOf(name: string): string {
  return createHash("sha256").update(name).digest("hex");
}

async function count(client: Redis, key: string, windowSeconds: number): Promise<number> {
  const replies = await client.multi().incr(key).expire(key, windowSeconds, "NX").exec();
  return Number(replies?.[0]?.[1] ?? 0);
}

/** Misses on one sign-in name from any address, and misses from one address over every name; names come spelled by signInName. */
@Injectable()
export class LoginLockout {
  private readonly log = new Logger(LoginLockout.name);

  constructor(
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly bus: EventEmitter2,
  ) {}

  /** Seconds left on this name's lock, 0 when it may try. */
  async lockedFor(name: string): Promise<number> {
    const left = await this.redis.quick((client) => client.ttl(AUTH_KEYS.loginLock(hashOf(name))));
    return left !== null && left > 0 ? left : 0;
  }

  /** Whether this address has missed too often, over every name, to try again in this window. */
  async addressSpent(address: string | undefined): Promise<boolean> {
    const misses = await this.redis.quick((client) => client.get(AUTH_KEYS.addressMisses(address ?? "unknown")));
    return misses !== null && Number(misses) >= this.config.get("LOGIN_IP_MISSES", { infer: true });
  }

  /** Count one miss; the miss that reaches the limit closes the name for a while. */
  async missed(name: string, userId: string | null, address: string | undefined): Promise<void> {
    const key = hashOf(name);
    const window = this.config.get("LOGIN_LOCK_MINUTES", { infer: true }) * SECONDS_PER_MINUTE;
    const lockAfter = this.config.get("LOGIN_LOCK_AFTER", { infer: true });
    const locked = await this.redis.quick(async (client) => {
      await count(client, AUTH_KEYS.addressMisses(address ?? "unknown"), window);
      if ((await count(client, AUTH_KEYS.loginMisses(key), window)) < lockAfter) {
        return false;
      }
      await client.multi().set(AUTH_KEYS.loginLock(key), "1", "EX", window).del(AUTH_KEYS.loginMisses(key)).exec();
      return true;
    });
    if (locked === null) {
      this.log.warn("a missed login went uncounted");
      return;
    }
    if (locked && userId !== null) {
      await this.audit.record({
        action: AUDIT_ACTIONS.USER_LOCKED,
        subject: AUDIT_SUBJECTS.USER,
        subjectId: userId,
        meta: { minutes: window / SECONDS_PER_MINUTE },
      });
      this.bus.emit(ACCOUNT_LOCKED, { userId, minutes: window / SECONDS_PER_MINUTE, at: new Date() } satisfies AccountLocked);
    }
  }

  /** Forget the misses on this name once its owner has proved who they are. */
  async clear(name: string): Promise<void> {
    const key = hashOf(name);
    if ((await this.redis.quick((client) => client.del(AUTH_KEYS.loginMisses(key), AUTH_KEYS.loginLock(key)))) === null) {
      this.log.warn("login misses not cleared");
    }
  }
}
