import type { Role } from "@prisma/client";

/** What an access token carries; sid names the session row it was issued under. */
export interface AccessClaims {
  sub: string;
  role: Role;
  sid: string;
}

/** What a refresh token carries; sid names the row, jti the one token that row accepts. */
export interface RefreshClaims {
  sub: string;
  sid: string;
  jti: string;
}

export const JWT_ALGORITHM = "HS256";

/** Raised when sessions close, all of an account's or only the named ones, so their sockets close too. */
export const SESSIONS_CUT = "auth.sessionsCut";

export interface SessionsCut {
  userIds: string[];
  sessionIds?: string[];
}

export const REFRESH_COOKIE = "sr_refresh";
// Only the auth routes ever see the refresh cookie (KEHOACH 10.14).
export const REFRESH_PATH = "/api/auth";
export const DOCS_COOKIE = "sr_docs";
export const DOCS_PASS_TTL_S = 60;
export const DOCS_SESSION_TTL_S = 1800;

/** Every Redis key the sign-in guards write, in one place so no two spell one differently. */
export const AUTH_KEYS = {
  loginMisses: (emailHash: string) => `auth:misses:${emailHash}`,
  loginLock: (emailHash: string) => `auth:lock:${emailHash}`,
  addressMisses: (address: string) => `auth:address:${address}`,
  accessCutoff: (userId: string) => `auth:cutoff:${userId}`,
  sessionCut: (sessionId: string) => `auth:cut:${sessionId}`,
  docsPass: (pass: string) => `auth:docs-pass:${pass}`,
  docsSession: (session: string) => `auth:docs:${session}`,
};

/** The one spelling of an address that sign-in looks up, accounts are stored under and the lock counts. */
export function normalEmail(email: string): string {
  return email.trim().toLowerCase();
}

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Milliseconds of a TTL as the env writes it, such as 15m; the env schema admits no other shape. */
export function ttlToMs(ttl: string): number {
  const match = /^(\d+)([smhd])$/.exec(ttl);
  return match ? Number(match[1]) * (UNIT_MS[match[2] ?? "s"] ?? 1000) : Number(ttl) * 1000;
}
