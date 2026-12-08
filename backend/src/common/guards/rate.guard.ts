import { HttpException, HttpStatus, Injectable, Logger, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import type { Request, Response } from "express";

import type { Env } from "../../config/env.schema.js";
import { RedisService } from "../../database/redis.service.js";
import type { AccessClaims } from "../../modules/auth/auth.types.js";
import { HEAVY_KEY } from "../decorators/heavy.decorator.js";

const WINDOW_SECONDS = 60;
const MS_PER_SECOND = 1000;

const RATE_KEYS = {
  account: (userId: string, window: number) => `rate:account:${userId}:${window}`,
  heavy: (userId: string, route: string, window: number) => `rate:heavy:${userId}:${route}:${window}`,
};

/** Requests per signed-in account per minute, and per heavy route apart; a caller without a token is Traefik's to
 *  limit by address. Runs after JwtAuthGuard, which names the account (KEHOACH 10.14). */
@Injectable()
export class RateGuard implements CanActivate {
  private readonly log = new Logger(RateGuard.name);
  private warnedWindow = -1;

  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") {
      return true;
    }
    const http = context.switchToHttp();
    const user = http.getRequest<Request & { user?: AccessClaims }>().user;
    if (user === undefined) {
      return true;
    }
    const nowSeconds = Date.now() / MS_PER_SECOND;
    const window = Math.floor(nowSeconds / WINDOW_SECONDS);
    const heavy = this.reflector.get<boolean>(HEAVY_KEY, context.getHandler()) === true;
    const keys = [RATE_KEYS.account(user.sub, window)];
    if (heavy) {
      keys.push(RATE_KEYS.heavy(user.sub, `${context.getClass().name}.${context.getHandler().name}`, window));
    }
    const counts = await this.redis.quick(async (client) => {
      const batch = client.multi();
      for (const key of keys) {
        batch.incr(key).expire(key, WINDOW_SECONDS, "NX");
      }
      return ((await batch.exec()) ?? []).filter((_, k) => k % 2 === 0).map(([, held]) => Number(held));
    });
    // Fail open: without Redis nothing is counted, and one warning a window says so (KEHOACH 10.14).
    if (counts === null) {
      if (this.warnedWindow !== window) {
        this.warnedWindow = window;
        this.log.warn("requests go uncounted while Redis is away");
      }
      return true;
    }
    const [all = 0, onRoute = 0] = counts;
    const over = all > this.config.get("RATE_ACCOUNT_PER_MINUTE", { infer: true }) || onRoute > this.config.get("RATE_HEAVY_PER_MINUTE", { infer: true });
    if (over) {
      const left = Math.max(1, Math.ceil((window + 1) * WINDOW_SECONDS - nowSeconds));
      http.getResponse<Response>().setHeader("Retry-After", String(left));
      throw new HttpException("RATE_LIMITED", HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
