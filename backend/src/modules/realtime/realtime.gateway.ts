import { Logger, type INestApplicationContext } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import { JwtService } from "@nestjs/jwt";
import { IoAdapter } from "@nestjs/platform-socket.io";
import { WebSocketGateway, WebSocketServer, type OnGatewayConnection, type OnGatewayDisconnect } from "@nestjs/websockets";
import type { Role } from "@prisma/client";
import type { Server, ServerOptions, Socket } from "socket.io";

import type { Env } from "../../config/env.schema.js";
import { AuthService } from "../auth/auth.service.js";
import { JWT_ALGORITHM, SESSIONS_CUT, type AccessClaims, type SessionsCut } from "../auth/auth.types.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { USER_FEED, type UserFeed } from "../notifications/notifications.service.js";

/** The path Traefik sends to the api for sockets (KEHOACH 10.2). */
export const SOCKET_PATH = "/ws";
const MS_PER_SECOND = 1000;
const STAFF: ReadonlySet<Role> = new Set(["ADMIN", "ENGINEER"]);

interface Watcher {
  userId: string;
  role: Role;
  sessionId: string;
  goodUntilMs: number;
}

/** Socket.io takes its CORS list when the server is made, so the one REST answers reaches it here. */
export class FeedAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly origins: string[],
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    const cors = { origin: this.origins, credentials: true };
    return super.createIOServer(port, { ...options, path: SOCKET_PATH, cors } as ServerOptions) as Server;
  }
}

/** The web's live news: each board's reports go to the sockets allowed to see that board, one socket at a time. */
@WebSocketGateway({ namespace: "/feed" })
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly log = new Logger(RealtimeGateway.name);
  private readonly watchers = new Map<string, Watcher>();

  @WebSocketServer()
  private server?: Server;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly jwt: JwtService,
    private readonly auth: AuthService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    const claims = this.readTicket(client);
    // The same cutoff REST checks, so a locked or demoted login opens no socket.
    if (!claims || (await this.auth.accessCut(claims, claims.iat ?? 0))) {
      client.disconnect(true);
      return;
    }
    // A socket gone during the await already ran handleDisconnect, so nothing would delete it.
    if (!client.connected) {
      return;
    }
    this.watchers.set(client.id, {
      userId: claims.sub,
      role: claims.role,
      sessionId: claims.sid,
      goodUntilMs: (claims.exp ?? 0) * MS_PER_SECOND,
    });
  }

  handleDisconnect(client: Socket): void {
    this.watchers.delete(client.id);
  }

  @OnEvent(BOARD_FEED)
  publish(news: BoardFeed): void {
    const now = Date.now();
    for (const [id, watcher] of this.watchers) {
      if (!this.alive(id, watcher, now)) {
        continue;
      }
      if (STAFF.has(watcher.role)) {
        this.server?.to(id).emit(news.feed, { deviceId: news.deviceId, body: news.body });
      } else if (news.active && news.ownerId === watcher.userId && news.forOwner !== null) {
        this.server?.to(id).emit(news.feed, { deviceId: news.deviceId, body: news.forOwner === undefined ? news.body : news.forOwner });
      }
    }
  }

  /** A person's own notice news goes to that person's sockets and nobody else's (KEHOACH 10.11). */
  @OnEvent(USER_FEED)
  publishToUser(news: UserFeed): void {
    const now = Date.now();
    for (const [id, watcher] of this.watchers) {
      if (watcher.userId === news.userId && this.alive(id, watcher, now)) {
        this.server?.to(id).emit(news.feed, news.body);
      }
    }
  }

  /** Close the sockets of sessions that just closed: a role change, a lock, a new password, a sign-out. */
  @OnEvent(SESSIONS_CUT)
  drop(cut: SessionsCut): void {
    for (const [id, watcher] of this.watchers) {
      if (cut.userIds.includes(watcher.userId) || cut.sessionIds?.includes(watcher.sessionId)) {
        this.server?.to(id).disconnectSockets(true);
        this.watchers.delete(id);
      }
    }
  }

  get watching(): number {
    return this.watchers.size;
  }

  // A ticket REST would refuse buys no more here.
  private alive(id: string, watcher: Watcher, now: number): boolean {
    if (watcher.goodUntilMs > now) {
      return true;
    }
    this.server?.to(id).disconnectSockets(true);
    this.watchers.delete(id);
    return false;
  }

  private readTicket(client: Socket): (AccessClaims & { iat?: number; exp?: number }) | null {
    const token = (client.handshake.auth as { token?: unknown } | undefined)?.token;
    if (typeof token !== "string" || token === "") {
      return null;
    }
    try {
      return this.jwt.verify<AccessClaims & { iat?: number; exp?: number }>(token, {
        secret: this.config.get("JWT_ACCESS_SECRET", { infer: true }),
        algorithms: [JWT_ALGORITHM],
      });
    } catch {
      this.log.debug("a socket came with no live ticket");
      return null;
    }
  }
}
