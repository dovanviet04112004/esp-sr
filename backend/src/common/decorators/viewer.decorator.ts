import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Role } from "@prisma/client";

import type { AccessClaims } from "../../modules/auth/auth.types.js";

/** Who is calling, as JwtAuthGuard read it off the access token. */
export interface Viewer {
  userId: string;
  role: Role;
  sessionId: string;
}

export function viewerOf(claims: AccessClaims): Viewer {
  return { userId: claims.sub, role: claims.role, sessionId: claims.sid };
}

/** The caller of a guarded route. */
export const CurrentViewer = createParamDecorator((_data: unknown, context: ExecutionContext): Viewer => {
  const req = context.switchToHttp().getRequest<{ user: AccessClaims }>();
  return viewerOf(req.user);
});
