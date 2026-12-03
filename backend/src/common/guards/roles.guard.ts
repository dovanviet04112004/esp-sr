import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Role } from "@prisma/client";

import type { AccessClaims } from "../../modules/auth/auth.types.js";
import { ROLES_KEY } from "../decorators/roles.decorator.js";

/** A route that names roles opens only to them; one that names none opens to anyone signed in. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const wanted = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!wanted?.length) {
      return true;
    }
    const { user } = context.switchToHttp().getRequest<{ user?: AccessClaims }>();
    if (user === undefined || !wanted.includes(user.role)) {
      throw new ForbiddenException("FORBIDDEN_ROLE");
    }
    return true;
  }
}
