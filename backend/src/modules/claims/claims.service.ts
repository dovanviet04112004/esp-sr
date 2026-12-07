import { createHash, randomBytes } from "node:crypto";

import { ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { ClaimAskPayload } from "../../common/generated/claim_ask.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { AuthService, type IssuedTokens, type SignedInFrom } from "../auth/auth.service.js";
import { BoardOps } from "../devices/board-ops.service.js";
import { BoardTickets } from "../devices/board-tickets.service.js";
import { DEVICE_ACCEPTED, type DeviceAccepted } from "../devices/devices.feed.js";
import { DevicesService } from "../devices/devices.service.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { itemKey, NoticeItemsService } from "../notifications/notice-items.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { UsersService } from "../users/users.service.js";
import type { ClaimLinkView, ClaimSignUpDto, ClaimView } from "./dto/claim.dto.js";

const CODE_BYTES = 32;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
// A link stands this many sign-ups that fail on a taken name, then it is spent: it cannot be used to sound out accounts.
const SIGN_UP_TRIES = 5;
const TAKEN = new Set(["EMAIL_TAKEN", "PHONE_TAKEN"]);

const KEYS = {
  code: (hash: string) => `claim:code:${hash}`,
  device: (deviceId: string) => `claim:device:${deviceId}`,
  asked: (deviceId: string) => `claim:asked:${deviceId}`,
  misses: (address: string) => `claim:address:${address}`,
  signUps: (hash: string) => `claim:signups:${hash}`,
};

function fingerprint(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

/** Claim links: a board, or staff for it, asks for one; whoever opens it takes the board into a USER account (KEHOACH 10.6). */
@Injectable()
export class ClaimsService {
  private readonly log = new Logger(ClaimsService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly redis: RedisService,
    private readonly config: ConfigService<Env, true>,
    private readonly mqtt: MqttService,
    private readonly devices: DevicesService,
    private readonly ops: BoardOps,
    private readonly tickets: BoardTickets,
    private readonly auth: AuthService,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly items: NoticeItemsService,
    private readonly notices: NotificationsService,
    private readonly bus: EventEmitter2,
  ) {}

  /** Answer a board that asks for its claim link; a board asking in a burst is answered once per CLAIM_ASK_SECONDS. */
  @OnEvent(BOARD_EVENT.claim_ask)
  async onAsk(message: BoardMessage<ClaimAskPayload>): Promise<void> {
    // A kept copy is an old question; the board asks again when someone presses its button.
    if (message.retained) {
      return;
    }
    const deviceId = message.deviceId;
    const window = this.config.get("CLAIM_ASK_SECONDS", { infer: true });
    const first = await this.redis.quick((client) => client.set(KEYS.asked(deviceId), "1", "EX", window, "NX"));
    if (first !== "OK") {
      return;
    }
    try {
      const device = await this.db.device.upsert({
        where: { deviceId },
        create: { deviceId, online: true, lastSeenAt: message.receivedAt },
        update: {},
        select: { ownerId: true },
      });
      if (device.ownerId) {
        await this.mqtt.send("claim_offer", deviceId, { state: "OWNED" });
        return;
      }
      const expiresInS = this.config.get("CLAIM_CODE_MINUTES", { infer: true }) * SECONDS_PER_MINUTE;
      const url = await this.mint(deviceId, expiresInS);
      if (url) {
        await this.mqtt.send("claim_offer", deviceId, { state: "OFFERED", url, expiresInS });
      }
    } catch (error) {
      // No answer is an answer the board's page shows as "try again"; a retry here would only repeat the failure.
      this.log.warn(`claim link for ${deviceId} not sent: ${(error as Error).message}`);
    }
  }

  /** Staff make the same kind of link for a board that has no owner, to hand to whoever receives it. */
  async link(deviceId: string, viewer: Viewer): Promise<ClaimLinkView> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { ownerId: true } });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (device.ownerId) {
      throw new ConflictException("DEVICE_OWNED");
    }
    const seconds = this.config.get("CLAIM_LINK_HOURS", { infer: true }) * SECONDS_PER_HOUR;
    const url = await this.mint(deviceId, seconds);
    if (!url) {
      throw new HttpException("DEPENDENCY_DOWN", HttpStatus.SERVICE_UNAVAILABLE);
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DEVICE_CLAIM_LINK,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
    });
    return { url, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() };
  }

  /** The board a link gives, shown before anything is asked of whoever opened it; every bad link answers alike. */
  async look(code: string, address: string | undefined): Promise<ClaimView> {
    await this.spared(address);
    const deviceId = await this.redis.quick((client) => client.get(KEYS.code(fingerprint(code))));
    const device = deviceId
      ? await this.db.device.findUnique({ where: { deviceId }, select: { deviceId: true, name: true, chip: true, board: true, ownerId: true } })
      : null;
    if (!device || device.ownerId) {
      throw await this.refused(address);
    }
    return { deviceId: device.deviceId, name: device.name, chip: device.chip, board: device.board };
  }

  /** Spend the link for a signed-in USER: the board becomes theirs. */
  async take(code: string, viewer: Viewer, address: string | undefined): Promise<string> {
    await this.spared(address);
    const deviceId = await this.spend(code);
    if (!deviceId) {
      throw await this.refused(address);
    }
    await this.bind(deviceId, viewer.userId);
    return deviceId;
  }

  /** Make the account and give it the board in one go: sign-up exists only behind a live link (KEHOACH 10.6). */
  async signUp(body: ClaimSignUpDto, from: SignedInFrom): Promise<{ tokens: IssuedTokens; deviceId: string }> {
    await this.spared(from.ip);
    const hash = fingerprint(body.code);
    const held = await this.redis.quick((client) => client.get(KEYS.code(hash)));
    if (!held) {
      throw await this.refused(from.ip);
    }
    let user;
    try {
      user = await this.users.open({ ...body, role: "USER" }, null, "claim");
    } catch (error) {
      if (error instanceof ConflictException && TAKEN.has(error.message)) {
        await this.strike(hash, held);
      }
      throw error;
    }
    try {
      if ((await this.spend(body.code)) !== held) {
        throw new NotFoundException("CLAIM_INVALID");
      }
      await this.bind(held, user.id);
    } catch (error) {
      // The account exists only to hold this board; without the board it is taken back.
      await this.db.auditLog.deleteMany({ where: { OR: [{ subjectId: user.id }, { actorId: user.id }] } });
      await this.db.user.delete({ where: { id: user.id } });
      throw error;
    }
    return { tokens: await this.auth.openFor(user, from), deviceId: held };
  }

  /** A fresh code for the board, replacing any it had; only its sha256 is kept, with its life (KEHOACH 10.14). */
  private async mint(deviceId: string, seconds: number): Promise<string | null> {
    const code = randomBytes(CODE_BYTES).toString("base64url");
    const hash = fingerprint(code);
    const stored = await this.redis.quick(async (client) => {
      const old = await client.get(KEYS.device(deviceId));
      const writes = client.multi();
      if (old) {
        writes.del(KEYS.code(old));
      }
      await writes.set(KEYS.code(hash), deviceId, "EX", seconds).set(KEYS.device(deviceId), hash, "EX", seconds).exec();
      return true;
    });
    return stored ? `${this.config.get("WEB_PUBLIC_URL", { infer: true })}/claim?code=${code}` : null;
  }

  // One atomic read-and-delete: of two people pressing at once, one gets the board and the other a spent link.
  private async spend(code: string): Promise<string | null> {
    const hash = fingerprint(code);
    const deviceId = await this.redis.quick((client) => client.getdel(KEYS.code(hash)));
    if (deviceId) {
      await this.redis.quick((client) => client.del(KEYS.device(deviceId), KEYS.signUps(hash)));
    }
    return deviceId;
  }

  private async bind(deviceId: string, userId: string): Promise<void> {
    const bound = await this.db.device.updateMany({ where: { deviceId, ownerId: null }, data: { ownerId: userId, status: "ACTIVE" } });
    if (bound.count === 0) {
      throw new ConflictException("CLAIM_TAKEN");
    }
    const subject = { type: "DEVICE" as const, id: deviceId, deviceId };
    await this.items.close(itemKey("BOARD_PENDING", deviceId), { state: "DONE", outcome: "ACCEPTED", actorId: userId });
    await this.notices.raise("BOARD_CLAIMED", subject, {});
    await this.audit.record({
      actorId: userId,
      action: AUDIT_ACTIONS.DEVICE_CLAIM,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
      meta: { ownerId: userId },
    });
    await this.devices.republish(deviceId);
    await this.ops.handOver(deviceId);
    await this.tickets.offer(deviceId);
    await this.bus.emitAsync(DEVICE_ACCEPTED, { deviceId, actorId: userId } satisfies DeviceAccepted);
  }

  private async strike(hash: string, deviceId: string): Promise<void> {
    const window = this.config.get("CLAIM_LINK_HOURS", { infer: true }) * SECONDS_PER_HOUR;
    const tries = await this.redis.quick(async (client) => {
      const replies = await client.multi().incr(KEYS.signUps(hash)).expire(KEYS.signUps(hash), window, "NX").exec();
      return Number(replies?.[0]?.[1] ?? 0);
    });
    if ((tries ?? 0) >= SIGN_UP_TRIES) {
      await this.redis.quick((client) => client.del(KEYS.code(hash), KEYS.device(deviceId), KEYS.signUps(hash)));
    }
  }

  // An address that keeps presenting bad links is turned away for a while, as at the sign-in door.
  private async spared(address: string | undefined): Promise<void> {
    const misses = await this.redis.quick((client) => client.get(KEYS.misses(address ?? "unknown")));
    if (Number(misses ?? 0) >= this.config.get("LOGIN_IP_MISSES", { infer: true })) {
      throw new HttpException("RATE_LIMITED", HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private async refused(address: string | undefined): Promise<NotFoundException> {
    const window = this.config.get("LOGIN_LOCK_MINUTES", { infer: true }) * SECONDS_PER_MINUTE;
    const key = KEYS.misses(address ?? "unknown");
    await this.redis.quick((client) => client.multi().incr(key).expire(key, window, "NX").exec());
    return new NotFoundException("CLAIM_INVALID");
  }
}
