import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { mergeMap, type Observable } from "rxjs";

import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../../modules/audit/audit-actions.js";
import { AuditService } from "../../modules/audit/audit.service.js";
import type { AccessClaims } from "../../modules/auth/auth.types.js";
import { AUDITED_IN_SERVICE, NOT_AUDITED } from "../decorators/audited.decorator.js";

const READ_ONLY = new Set(["GET", "HEAD", "OPTIONS"]);
const ACTOR = Symbol("auditActor");

type Traced = Request & { user?: AccessClaims; [ACTOR]?: string };

/** Name who acted on a request no token vouched for, as a login does once the password checks. */
export function actedAs(req: Request, userId: string): void {
  (req as Traced)[ACTOR] = userId;
}

/** Every successful write leaves a row, unless its service writes a richer one itself (KEHOACH 10.5). */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly audit: AuditService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Traced>();
    const targets = [context.getHandler(), context.getClass()];
    const skip =
      this.reflector.getAllAndOverride<boolean>(NOT_AUDITED, targets) ||
      this.reflector.getAllAndOverride<boolean>(AUDITED_IN_SERVICE, targets);
    if (READ_ONLY.has(req.method) || skip) {
      return next.handle();
    }
    return next.handle().pipe(
      // Success only, and written before the answer: a 2xx means the row is there. record never throws.
      mergeMap(async (body: unknown) => {
        await this.audit.record({
          actorId: req.user?.sub ?? req[ACTOR],
          action: AUDIT_ACTIONS.ROUTE_WRITE,
          subject: AUDIT_SUBJECTS.ROUTE,
          subjectId: (req.route as { path?: string } | undefined)?.path ?? req.path,
          meta: { method: req.method, params: req.params },
        });
        return body;
      }),
    );
  }
}
