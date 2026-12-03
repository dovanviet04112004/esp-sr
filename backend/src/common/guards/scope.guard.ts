import { Injectable, NotFoundException, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Prisma } from "@prisma/client";
import type { Request } from "express";

import { PrismaService } from "../../database/prisma.service.js";
import type { AccessClaims } from "../../modules/auth/auth.types.js";
import { SCOPED_KEY, type ScopeRule } from "../decorators/scoped.decorator.js";
import type { Viewer } from "../decorators/viewer.decorator.js";

/** The boards a list may show this viewer: every board for staff, their own for USER (KEHOACH 10.4). */
export function deviceScope(viewer: Viewer): Prisma.DeviceWhereInput {
  return viewer.role === "USER" ? { ownerId: viewer.userId } : {};
}

/** USER reaches only what they own; anything else answers as if it did not exist, so nothing leaks its name. */
@Injectable()
export class ScopeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<ScopeRule | undefined>(SCOPED_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const req = context.switchToHttp().getRequest<Request & { user?: AccessClaims }>();
    if (!rule || req.user?.role !== "USER") {
      return true;
    }
    const named = req.params[rule.param];
    const device =
      typeof named === "string"
        ? await this.db.device.findUnique({ where: { deviceId: named }, select: { ownerId: true } })
        : null;
    if (device?.ownerId !== req.user.sub) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    return true;
  }
}
