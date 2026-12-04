import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { CookieOptions, Request, Response } from "express";

import type { Env } from "../../config/env.schema.js";
import type { IssuedTokens, SignedInFrom } from "./auth.service.js";
import { REFRESH_COOKIE, REFRESH_PATH, ttlToMs } from "./auth.types.js";
import type { SessionView } from "./dto/auth.dto.js";

const USER_AGENT_MAX = 256;

/** Where a session is being opened from, as its Session row keeps it. */
export function fromOf(req: Request): SignedInFrom {
  return { userAgent: req.headers["user-agent"]?.slice(0, USER_AGENT_MAX), ip: req.ip };
}

/** The refresh cookie of a session: set by every door that opens one, cleared by every door that ends one (KEHOACH 10.14). */
@Injectable()
export class SessionCookie {
  constructor(private readonly config: ConfigService<Env, true>) {}

  /** Put the refresh token in its cookie and answer the rest of the session to the browser. */
  give(tokens: IssuedTokens, res: Response): SessionView {
    res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
      ...this.options(),
      maxAge: ttlToMs(this.config.get("JWT_REFRESH_TTL", { infer: true })),
    });
    return { accessToken: tokens.accessToken, user: tokens.user };
  }

  clear(res: Response): void {
    res.clearCookie(REFRESH_COOKIE, this.options());
  }

  private options(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.config.get("COOKIE_SECURE", { infer: true }),
      sameSite: "strict",
      path: REFRESH_PATH,
    };
  }
}
