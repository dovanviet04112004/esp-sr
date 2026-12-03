import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import type { Request } from "express";

import type { Env } from "../../config/env.schema.js";
import { AuthService } from "../../modules/auth/auth.service.js";
import { JWT_ALGORITHM, type AccessClaims } from "../../modules/auth/auth.types.js";
import { PUBLIC_KEY } from "../decorators/public.decorator.js";

const BEARER = "Bearer ";

/** Every route asks for a live access token unless it is marked @Public (KEHOACH 10.14). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const req = context.switchToHttp().getRequest<Request & { user?: AccessClaims }>();
    const header = req.headers.authorization ?? "";
    if (!header.startsWith(BEARER)) {
      throw new UnauthorizedException("UNAUTHENTICATED");
    }
    let claims: AccessClaims & { iat: number };
    try {
      claims = await this.jwt.verifyAsync(header.slice(BEARER.length), {
        secret: this.config.get("JWT_ACCESS_SECRET", { infer: true }),
        algorithms: [JWT_ALGORITHM],
      });
    } catch {
      throw new UnauthorizedException("TOKEN_INVALID");
    }
    // A signature outlives a demotion or a lock; the cutoff says the token died with its sessions.
    if (await this.auth.accessCut(claims, claims.iat)) {
      throw new UnauthorizedException("SESSION_CLOSED");
    }
    req.user = { sub: claims.sub, role: claims.role, sid: claims.sid };
    return true;
  }
}
