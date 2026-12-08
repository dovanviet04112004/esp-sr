import { createHash, randomBytes, randomUUID } from "node:crypto";

import { HttpException, HttpStatus, Injectable, Logger, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { JwtService } from "@nestjs/jwt";
import type { User } from "@prisma/client";

import { addressOf } from "../../common/places.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import {
  AUTH_KEYS,
  DOCS_PASS_TTL_S,
  DOCS_SESSION_TTL_S,
  JWT_ALGORITHM,
  accountOf,
  SESSIONS_CUT,
  signInName,
  ttlToMs,
  type AccessClaims,
  type RefreshClaims,
  type SessionsCut,
} from "./auth.types.js";
import { LoginLockout } from "./login-lockout.service.js";
import { hashPassword, verifyPassword } from "./password.js";

const PASS_BYTES = 32;

/** A fresh pair, and the account it belongs to. */
export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  user: Pick<User, "id" | "email" | "phone" | "provinceCode" | "wardCode" | "addressLine" | "name" | "role"> & { address: string | null };
}

/** What the session row records about the browser it belongs to. */
export interface SignedInFrom {
  userAgent?: string;
  ip?: string;
}

/** An account as its own session sees it, the address named from its codes. */
export function seenAs(user: User): IssuedTokens["user"] {
  const { id, email, phone, provinceCode, wardCode, addressLine, name, role } = user;
  return { id, email, phone, provinceCode, wardCode, addressLine, name, role, address: addressOf(user) };
}

function fingerprint(jti: string): string {
  return createHash("sha256").update(jti).digest("hex");
}

@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
    private readonly redis: RedisService,
    private readonly lockout: LoginLockout,
    private readonly audit: AuditService,
    private readonly bus: EventEmitter2,
  ) {}

  /** Trade an email or a phone and its password for a session (KEHOACH 10.14). */
  async signIn(login: string, password: string, from: SignedInFrom): Promise<IssuedTokens> {
    const name = signInName(login);
    // A spent address or a locked name costs no scrypt, known or not.
    if (await this.lockout.addressSpent(from.ip)) {
      throw new HttpException("RATE_LIMITED", HttpStatus.TOO_MANY_REQUESTS);
    }
    if ((await this.lockout.lockedFor(name, from.ip)) > 0) {
      throw new HttpException("AUTH_LOCKED", HttpStatus.TOO_MANY_REQUESTS);
    }
    const user = await this.db.user.findUnique({ where: accountOf(name) });
    const ok = await verifyPassword(password, user?.passwordHash);
    // An unknown name, a wrong password and a closed account answer alike: the caller has proved nothing yet.
    if (!user || !ok || !user.active) {
      await this.lockout.missed(name, user?.id ?? null, from.ip);
      throw new UnauthorizedException("CREDENTIALS_REJECTED");
    }
    await this.lockout.clear(name, from.ip);
    await this.makeRoom(user.id);
    return this.issue(user, from);
  }

  /** Open a session for an account another door has just vouched for, such as a sign-up behind a claim link. */
  async openFor(user: User, from: SignedInFrom): Promise<IssuedTokens> {
    await this.makeRoom(user.id);
    return this.issue(user, from);
  }

  /** Trade a refresh token for a new pair; a jti its session no longer holds is a replay and ends that session. */
  async rotate(claims: RefreshClaims): Promise<IssuedTokens> {
    const session = await this.db.session.findUnique({ where: { id: claims.sid }, include: { user: true } });
    const now = new Date();
    if (!session || session.userId !== claims.sub || session.revokedAt !== null || session.expiresAt <= now) {
      throw new UnauthorizedException("SESSION_CLOSED");
    }
    if (session.tokenHash !== fingerprint(claims.jti)) {
      await this.close(session.id);
      this.log.warn(`refresh replayed on session ${session.id}, that browser signed out`);
      throw new UnauthorizedException("REFRESH_REPLAYED");
    }
    if (!session.user.active) {
      await this.closeAll(session.userId);
      throw new UnauthorizedException("ACCOUNT_CLOSED");
    }
    const jti = randomUUID();
    const renewed = await this.db.session.updateMany({
      where: { id: session.id, tokenHash: session.tokenHash, revokedAt: null },
      data: { tokenHash: fingerprint(jti), expiresAt: this.refreshExpiry(), lastSeenAt: now },
    });
    // A renewal racing this one on the same jti won, so the jti here is spent.
    if (renewed.count === 0) {
      await this.close(session.id);
      throw new UnauthorizedException("REFRESH_REPLAYED");
    }
    return this.sign(session.user, session.id, jti);
  }

  /** Change one's own password; every browser signs out, this one too, as face attendance does (KEHOACH 10.14). */
  async changePassword(userId: string, current: string, next: string, address?: string): Promise<void> {
    const user = await this.db.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new UnauthorizedException("SESSION_CLOSED");
    }
    // A held token must not become a free guesser of the password, so misses here count as at sign-in.
    const name = user.email ?? user.phone ?? user.id;
    if ((await this.lockout.lockedFor(name, address)) > 0) {
      throw new HttpException("AUTH_LOCKED", HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!(await verifyPassword(current, user.passwordHash))) {
      await this.lockout.missed(name, user.id, address);
      throw new UnauthorizedException("CREDENTIALS_REJECTED");
    }
    await this.db.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(next) } });
    await this.closeAll(userId);
    await this.audit.record({
      actorId: userId,
      action: AUDIT_ACTIONS.OWN_PASSWORD,
      subject: AUDIT_SUBJECTS.USER,
      subjectId: userId,
    });
  }

  /** Sign one browser out, the others stay signed in; the push device it names stops showing the account's notices. */
  async signOut(sessionId: string, userId: string, pushEndpoint?: string): Promise<void> {
    await this.close(sessionId);
    if (pushEndpoint) {
      await this.db.pushSubscription.deleteMany({ where: { userId, endpoint: pushEndpoint } });
    }
    const keepS = Math.ceil(ttlToMs(this.config.get("JWT_ACCESS_TTL", { infer: true })) / 1000);
    if ((await this.redis.quick((client) => client.set(AUTH_KEYS.sessionCut(sessionId), "1", "EX", keepS))) === null) {
      this.log.warn("session cut not written; its access token runs to its own expiry");
    }
    this.bus.emit(SESSIONS_CUT, { userIds: [], sessionIds: [sessionId] } satisfies SessionsCut);
  }

  /** Sign every browser of an account out and end its access tokens now: a new role, a lock, a new password. */
  async closeAll(userId: string): Promise<void> {
    await this.db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    const at = Math.floor(Date.now() / 1000);
    const keepS = Math.ceil(ttlToMs(this.config.get("JWT_ACCESS_TTL", { infer: true })) / 1000);
    if ((await this.redis.quick((client) => client.set(AUTH_KEYS.accessCutoff(userId), String(at), "EX", keepS))) === null) {
      this.log.warn("access cutoff not written; tokens run to their own expiry");
    }
    this.bus.emit(SESSIONS_CUT, { userIds: [userId] } satisfies SessionsCut);
  }

  /** Whether an access token predates its account's cutoff or its own session's sign-out. */
  async accessCut(claims: Pick<AccessClaims, "sub" | "sid">, iat: number): Promise<boolean> {
    const keys = [AUTH_KEYS.accessCutoff(claims.sub), AUTH_KEYS.sessionCut(claims.sid)];
    const [at, sessionCut] = (await this.redis.quick((client) => client.mget(...keys))) ?? [];
    if (sessionCut) {
      return true;
    }
    if (!at || iat > Number(at)) {
      return false;
    }
    if (iat < Number(at)) {
      return true;
    }
    // The cut's own second is settled by the session row, since every cut closes the account's sessions.
    const session = await this.db.session.findUnique({ where: { id: claims.sid }, select: { revokedAt: true } });
    return session === null || session.revokedAt !== null;
  }

  /** A one-use pass a browser trades for a session on the API reference. */
  async issueDocsPass(userId: string): Promise<{ pass: string; expiresInSeconds: number }> {
    const pass = randomBytes(PASS_BYTES).toString("base64url");
    await this.redis.client.set(AUTH_KEYS.docsPass(pass), userId, "EX", DOCS_PASS_TTL_S);
    return { pass, expiresInSeconds: DOCS_PASS_TTL_S };
  }

  /** Spend a pass on a reference session id; null when the pass is unknown, spent, or its holder no ADMIN now. */
  async openDocs(pass: string): Promise<string | null> {
    const userId = await this.redis.quick((client) => client.getdel(AUTH_KEYS.docsPass(pass)));
    if (!userId || !(await this.isAdmin(userId))) {
      return null;
    }
    const session = randomBytes(PASS_BYTES).toString("base64url");
    const stored = await this.redis.quick((client) =>
      client.set(AUTH_KEYS.docsSession(session), userId, "EX", DOCS_SESSION_TTL_S),
    );
    return stored === null ? null : session;
  }

  /** Whether a reference session stands: live, and its account still an active ADMIN. */
  async docsSessionStands(session: string): Promise<boolean> {
    const userId = await this.redis.quick((client) => client.get(AUTH_KEYS.docsSession(session)));
    return userId !== null && (await this.isAdmin(userId));
  }

  async me(userId: string): Promise<IssuedTokens["user"]> {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, phone: true, provinceCode: true, wardCode: true, addressLine: true, name: true, role: true },
    });
    if (!user) {
      throw new UnauthorizedException("SESSION_CLOSED");
    }
    return { ...user, address: addressOf(user) };
  }

  private async isAdmin(userId: string): Promise<boolean> {
    const user = await this.db.user.findUnique({ where: { id: userId }, select: { active: true, role: true } });
    return user?.active === true && user.role === "ADMIN";
  }

  private async close(sessionId: string): Promise<void> {
    await this.db.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  // The oldest browsers give way once an account holds SESSIONS_PER_USER of them.
  private async makeRoom(userId: string): Promise<void> {
    const now = new Date();
    await this.db.session.deleteMany({ where: { userId, OR: [{ expiresAt: { lte: now } }, { revokedAt: { not: null } }] } });
    const spare = await this.db.session.findMany({
      where: { userId },
      orderBy: { lastSeenAt: "desc" },
      select: { id: true },
      skip: this.config.get("SESSIONS_PER_USER", { infer: true }) - 1,
    });
    if (spare.length > 0) {
      await this.db.session.deleteMany({ where: { id: { in: spare.map((one) => one.id) } } });
    }
  }

  private refreshExpiry(): Date {
    return new Date(Date.now() + ttlToMs(this.config.get("JWT_REFRESH_TTL", { infer: true })));
  }

  private async issue(user: User, from: SignedInFrom): Promise<IssuedTokens> {
    const jti = randomUUID();
    const session = await this.db.session.create({
      data: {
        userId: user.id,
        tokenHash: fingerprint(jti),
        expiresAt: this.refreshExpiry(),
        userAgent: from.userAgent ?? null,
        ip: from.ip ?? null,
      },
      select: { id: true },
    });
    return this.sign(user, session.id, jti);
  }

  private sign(user: User, sessionId: string, jti: string): IssuedTokens {
    const access: AccessClaims = { sub: user.id, role: user.role, sid: sessionId };
    const refresh: RefreshClaims = { sub: user.id, sid: sessionId, jti };
    const accessToken = this.jwt.sign(access, {
      secret: this.config.get("JWT_ACCESS_SECRET", { infer: true }),
      expiresIn: this.config.get("JWT_ACCESS_TTL", { infer: true }) as `${number}${"s" | "m" | "h" | "d"}`,
      algorithm: JWT_ALGORITHM,
    });
    const refreshToken = this.jwt.sign(refresh, {
      secret: this.config.get("JWT_REFRESH_SECRET", { infer: true }),
      expiresIn: this.config.get("JWT_REFRESH_TTL", { infer: true }) as `${number}${"s" | "m" | "h" | "d"}`,
      algorithm: JWT_ALGORITHM,
    });
    return { accessToken, refreshToken, user: seenAs(user) };
  }
}
