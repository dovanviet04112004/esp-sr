import { createHash, timingSafeEqual } from "node:crypto";

import {
  applyDecorators,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";

import { Public } from "../../common/decorators/public.decorator.js";
import type { Env } from "../../config/env.schema.js";

export const VOICE_WORKER_KEY = "voiceWorker";
const BEARER = "Bearer ";

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Lets through the voice container holding VOICE_WORKER_TOKEN; no person ever uses this door (KEHOACH 10.17). */
@Injectable()
export class VoiceWorkerGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const want = this.config.get("VOICE_WORKER_TOKEN", { infer: true });
    if (!want) {
      throw new ForbiddenException("VOICE_WORKER_OFF");
    }
    const header = context.switchToHttp().getRequest<Request>().headers.authorization ?? "";
    const given = header.startsWith(BEARER) ? header.slice(BEARER.length) : "";
    // Equal-length digests, so the comparison takes the same time whatever arrives.
    if (!timingSafeEqual(digest(given), digest(want))) {
      throw new UnauthorizedException("VOICE_TOKEN_REJECTED");
    }
    return true;
  }
}

/** Open a route to the voice container and to nobody signed in; the reference's callers line reads it back. */
export const ForVoiceWorker = (): MethodDecorator => applyDecorators(Public(), SetMetadata(VOICE_WORKER_KEY, true), UseGuards(VoiceWorkerGuard));
