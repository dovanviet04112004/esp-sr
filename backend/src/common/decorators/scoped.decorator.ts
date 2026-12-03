import { SetMetadata } from "@nestjs/common";

export const SCOPED_KEY = "scoped";

export type ScopeKind = "device";

export interface ScopeRule {
  kind: ScopeKind;
  /** The route parameter that names the thing. */
  param: string;
}

/** Hold USER to the things they own on this route; ScopeGuard answers 404 for the rest (KEHOACH 10.4). */
export const Scoped = (kind: ScopeKind, param: string): MethodDecorator & ClassDecorator =>
  SetMetadata(SCOPED_KEY, { kind, param } satisfies ScopeRule);
