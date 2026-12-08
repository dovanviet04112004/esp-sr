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

/** Raised when the sign-in name of an account locks after too many misses, for the ADMIN's bell (KEHOACH 10.11, 10.14). */
export const ACCOUNT_LOCKED = "auth.accountLocked";

export interface AccountLocked {
  userId: string;
  minutes: number;
  at: Date;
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
  pairMisses: (emailHash: string, address: string) => `auth:misses:${emailHash}:${address}`,
  pairLock: (emailHash: string, address: string) => `auth:lock:${emailHash}:${address}`,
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

const PHONE_SEPARATORS = /[\s.()-]/g;
const VN_CODE = "+84";
/** A phone as stored: a Vietnamese number from 0, or another country's from + and its code (KEHOACH 10.5). */
export const PHONE = /^(0[0-9]{9,10}|\+[1-9][0-9]{7,14})$/;

/** The one spelling of a phone, as normalEmail is for an address: separators gone, +84 written as 0. */
export function normalPhone(phone: string): string {
  const bare = phone.trim().replace(PHONE_SEPARATORS, "");
  return bare.startsWith(VN_CODE) ? `0${bare.slice(VN_CODE.length)}` : bare;
}

/** What a sign-in box holds, spelled as stored: an address when it has an @, a phone otherwise. */
export function signInName(typed: string): string {
  return typed.includes("@") ? normalEmail(typed) : normalPhone(typed);
}

/** The account a spelled sign-in name finds; a normalised phone never holds an @. */
export function accountOf(name: string): { email: string } | { phone: string } {
  return name.includes("@") ? { email: name } : { phone: name };
}

/** The fields an account's contact lacks: a sign-in name at all, and a phone for an end user (KEHOACH 10.5). */
export function contactGaps(role: Role, email: string | null, phone: string | null): string[] {
  if (role === "USER" && !phone) {
    return ["phone"];
  }
  return email || phone ? [] : ["email", "phone"];
}

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Milliseconds of a TTL as the env writes it, such as 15m; the env schema admits no other shape. */
export function ttlToMs(ttl: string): number {
  const match = /^(\d+)([smhd])$/.exec(ttl);
  return match ? Number(match[1]) * (UNIT_MS[match[2] ?? "s"] ?? 1000) : Number(ttl) * 1000;
}
