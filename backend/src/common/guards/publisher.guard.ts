import { createHash, timingSafeEqual } from "node:crypto";

import { ForbiddenException, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";

import type { Env } from "../../config/env.schema.js";

const BEARER = "Bearer ";
// make release-token hands out 64 hex characters; anything shorter was never a machine's token.
const TOKEN_MIN = 32;

/** A request the publisher guard let through, with the machine its token names. */
export type Published = Request & { publisher?: string };

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Lets through a machine holding a token whose sha256 RELEASE_PUBLISHERS keeps, and names it; no person's session
 *  opens this door, an ADMIN's included (KEHOACH 10.10, 10.14). */
@Injectable()
export class PublisherGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const publishers = this.config.get("RELEASE_PUBLISHERS", { infer: true });
    if (publishers.length === 0) {
      throw new ForbiddenException("PUBLISHING_OFF");
    }
    const req = context.switchToHttp().getRequest<Published>();
    const header = req.headers.authorization ?? "";
    const token = header.startsWith(BEARER) ? header.slice(BEARER.length) : "";
    const given = digest(token);
    let machine: string | undefined;
    // Every entry is compared, so the time taken tells nothing of which one matched.
    for (const one of publishers) {
      if (timingSafeEqual(given, Buffer.from(one.digest, "hex"))) {
        machine = one.name;
      }
    }
    if (token.length < TOKEN_MIN || machine === undefined) {
      throw new UnauthorizedException("PUBLISH_TOKEN_REJECTED");
    }
    req.publisher = machine;
    return true;
  }
}
