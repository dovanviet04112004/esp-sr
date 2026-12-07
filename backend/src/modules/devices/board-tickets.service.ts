import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import { JwtService } from "@nestjs/jwt";
import type { Device } from "@prisma/client";

import type { StatusPayload } from "../../common/generated/status.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { JWT_ALGORITHM } from "../auth/auth.types.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";

const MS_PER_DAY = 86_400_000;
const MS_PER_S = 1000;
// The id firmware gives itself, sr- and the MAC in lower-case hex (sys_storage); no other name is a board's.
const BOARD_NAME = /^sr-[0-9a-f]{12}$/;
const TICKET_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
// The recovery app reports fw as recovery-<version> (KEHOACH 7.6).
const RECOVERY_FW = "recovery-";

/** EMQX's answer to one login: ignore hands it to the broker's own table (KEHOACH 10.6). */
export type BrokerVerdict = "allow" | "deny" | "ignore";

interface TicketClaims {
  sub: string;
  jti: string;
}

type Held = Pick<Device, "status" | "online" | "ticketHash" | "prevTicketHash" | "ticketIssuedAt" | "ticketExpiresAt" | "ticketUsedAt">;

function digestOf(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

/** Each board's own broker password: a ticket the api signs, sends on down/ticket and checks for EMQX (KEHOACH 10.6). */
@Injectable()
export class BoardTickets {
  private readonly log = new Logger(BoardTickets.name);
  private readonly secret: string;
  private readonly lifeMs: number;
  private readonly renewMs: number;
  private readonly batch: Buffer[];

  constructor(
    private readonly db: PrismaService,
    private readonly jwt: JwtService,
    private readonly mqtt: MqttService,
    config: ConfigService<Env, true>,
  ) {
    this.secret = config.get("BOARD_TICKET_SECRET", { infer: true });
    this.lifeMs = config.get("BOARD_TICKET_DAYS", { infer: true }) * MS_PER_DAY;
    this.renewMs = config.get("BOARD_TICKET_RENEW_DAYS", { infer: true }) * MS_PER_DAY;
    this.batch = config.get("BOARD_BATCH_TOKENS", { infer: true }).map(digestOf);
  }

  /** Whether EMQX lets one login in: a ticket or a batch token of a board's name, anything else to the broker's table. */
  async judge(username: string, password: string, clientId: string): Promise<BrokerVerdict> {
    if (!BOARD_NAME.test(username)) {
      return "ignore";
    }
    const ticket = TICKET_SHAPE.test(password);
    if (!ticket && !this.isBatch(password)) {
      return "ignore";
    }
    if (clientId !== username) {
      return "deny";
    }
    return ticket ? this.judgeTicket(username, password) : this.judgeBatch(username);
  }

  /** A board online now gets a ticket when it has none it logs in with, logs in with the one before, or its ticket
   *  nears its end. online: the board has just said ONLINE, so the row's flag another listener writes is not read.
   *  @return false when the board needs none or the broker is down */
  async offer(deviceId: string, { online = false } = {}): Promise<boolean> {
    const device = await this.db.device.findUnique({ where: { deviceId } });
    if (!device || device.status !== "ACTIVE" || !(online || device.online) || !this.wants(device)) {
      return false;
    }
    const jti = randomUUID();
    const token = this.jwt.sign({ sub: deviceId, jti } satisfies TicketClaims, {
      secret: this.secret,
      expiresIn: Math.floor(this.lifeMs / MS_PER_S),
      algorithm: JWT_ALGORITHM,
    });
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + this.lifeMs);
    // The ticket the board logs in with stays good until it logs in with the new one; a second offer at once loses.
    const kept = await this.db.device.updateMany({
      where: { deviceId, ticketHash: device.ticketHash, prevTicketHash: device.prevTicketHash },
      data: {
        ticketHash: digestOf(token).toString("hex"),
        prevTicketHash: device.prevTicketHash ?? device.ticketHash,
        ticketIssuedAt: issuedAt,
        ticketExpiresAt: expiresAt,
      },
    });
    if (kept.count === 0) {
      return false;
    }
    try {
      await this.mqtt.send("ticket", deviceId, { token, expiresAt: Math.floor(expiresAt.getTime() / MS_PER_S) });
    } catch (error) {
      this.log.warn(`${deviceId}: ticket not sent: ${(error as Error).message}`);
      return false;
    }
    this.log.log(`${deviceId}: ticket sent, good until ${expiresAt.toISOString()}`);
    return true;
  }

  /** Take a board's ticket away and send it back to wait for acceptance: the batch token opens for it again, and the
   *  session it holds closes.
   *  @return whether the broker closed the session; false leaves it open until the board drops it */
  async revoke(deviceId: string): Promise<boolean> {
    await this.db.device.updateMany({
      where: { deviceId },
      data: { status: "PENDING", ticketHash: null, prevTicketHash: null, ticketIssuedAt: null, ticketExpiresAt: null, ticketUsedAt: null },
    });
    return this.mqtt.closeSession(deviceId);
  }

  /** A board that comes online is offered a ticket when it needs one; the broker's kept copy at start counts. */
  @OnEvent(BOARD_EVENT.status)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    // The recovery app takes no ticket; the firmware it boots is offered one as it comes online.
    if (message.payload.state === "ONLINE" && !message.payload.fw?.startsWith(RECOVERY_FW)) {
      await this.offer(message.deviceId, { online: true });
    }
  }

  // No ticket used yet; the one before still in use after a newer was sent; or the ticket near its end.
  private wants(device: Held): boolean {
    if (device.ticketUsedAt === null || device.ticketExpiresAt === null) {
      return true;
    }
    const onOlder = device.prevTicketHash !== null && device.ticketIssuedAt !== null && device.ticketUsedAt >= device.ticketIssuedAt;
    return onOlder || device.ticketExpiresAt.getTime() - Date.now() < this.renewMs;
  }

  private isBatch(password: string): boolean {
    const offered = digestOf(password);
    return this.batch.some((one) => timingSafeEqual(one, offered));
  }

  private async judgeTicket(deviceId: string, token: string): Promise<BrokerVerdict> {
    let claims: TicketClaims;
    try {
      claims = this.jwt.verify<TicketClaims>(token, { secret: this.secret, algorithms: [JWT_ALGORITHM] });
    } catch {
      return "deny";
    }
    if (claims.sub !== deviceId) {
      return "deny";
    }
    const hash = digestOf(token).toString("hex");
    const now = new Date();
    // Logging in with the newest ticket ends the switch: the one before stops opening.
    const newest = await this.db.device.updateMany({
      where: { deviceId, status: "ACTIVE", ticketHash: hash },
      data: { ticketUsedAt: now, prevTicketHash: null },
    });
    if (newest.count === 1) {
      return "allow";
    }
    const older = await this.db.device.updateMany({ where: { deviceId, status: "ACTIVE", prevTicketHash: hash }, data: { ticketUsedAt: now } });
    return older.count === 1 ? "allow" : "deny";
  }

  // Open only to a board the registry does not hold, one waiting to be accepted, or one that never logged in with a ticket.
  private async judgeBatch(deviceId: string): Promise<BrokerVerdict> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { status: true, ticketUsedAt: true } });
    return !device || device.status === "PENDING" || device.ticketUsedAt === null ? "allow" : "deny";
  }
}
