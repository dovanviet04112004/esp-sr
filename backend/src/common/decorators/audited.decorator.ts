import { SetMetadata } from "@nestjs/common";

export const NOT_AUDITED = "notAudited";

/** Mark a write whose success is no decision anybody traces back later, such as renewing a session. */
export const NotAudited = (): MethodDecorator => SetMetadata(NOT_AUDITED, true);

export const AUDITED_IN_SERVICE = "auditedInService";

/** Mark a write whose service records its own, richer entry, so the interceptor adds no route row beside it. */
export const AuditedInService = (): MethodDecorator => SetMetadata(AUDITED_IN_SERVICE, true);
