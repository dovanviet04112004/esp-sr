import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";

import { OUTBOX_CARD_FREE_MIN_PCT } from "../../common/generated/vision.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import type { StatusPayload } from "../../common/generated/status.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { ACCOUNT_LOCKED, type AccountLocked } from "../auth/auth.types.js";
import { DEVICE_HANDED_OVER } from "../devices/devices.feed.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { itemKey, NoticeItemsService } from "./notice-items.service.js";
import { CRASH_RESETS, RESET_NEWS_HOURS } from "./notice-kinds.js";
import { NotificationsService, type Subject } from "./notifications.service.js";

const KIB = 1024;
const PERCENT = 100;
const MS_PER_S = 1000;
const MS_PER_MIN = 60_000;
const MS_PER_HOUR = 3_600_000;
// Two heartbeats of one boot place its start a second or two apart, so a crash told in this window is the same boot.
const BOOT_SLACK_MS = 2 * MS_PER_MIN;

type Card = { problem: "NO_CARD" | "WRITE_FAILED" | "CARD_FULL"; freeMib: number; totalMib: number; writeFailures: number };

/** The card's worst trouble in a heartbeat, or null when it is fine (KEHOACH 10.11): no card, failed writes, then full. */
function cardTrouble(sd: NonNullable<HeartbeatPayload["sd"]>): Card | null {
  const numbers = { freeMib: sd.freeMib ?? 0, totalMib: sd.totalMib ?? 0, writeFailures: sd.writeFailures ?? 0 };
  if (!sd.mounted) {
    return { problem: "NO_CARD", ...numbers };
  }
  if (numbers.writeFailures > 0) {
    return { problem: "WRITE_FAILED", ...numbers };
  }
  const full = numbers.totalMib > 0 && numbers.freeMib * PERCENT < numbers.totalMib * OUTBOX_CARD_FREE_MIN_PCT;
  return full ? { problem: "CARD_FULL", ...numbers } : null;
}

/** What a board's own messages open and close at once (KEHOACH 10.11): its card, its RAM and its crashes from the heartbeat,
 *  its return from up/status; a board changing hands takes its work to the new owner. Quiet handlers: a notice that fails
 *  is logged, and the bridge never sends the message again for it. */
@Injectable()
export class BoardNotices {
  private readonly log = new Logger(BoardNotices.name);
  private readonly ramFloorKib: number;

  constructor(
    private readonly db: PrismaService,
    private readonly items: NoticeItemsService,
    private readonly notices: NotificationsService,
    config: ConfigService<Env, true>,
  ) {
    this.ramFloorKib = config.get("NOTICE_RAM_MIN_KIB", { infer: true });
  }

  @OnEvent(BOARD_EVENT.heartbeat)
  async onHeartbeat(message: BoardMessage<HeartbeatPayload>): Promise<void> {
    try {
      const board = await this.db.device.findFirst({ where: { deviceId: message.deviceId, status: "ACTIVE" }, select: { deviceId: true } });
      if (!board) {
        return;
      }
      const subject: Subject = { type: "DEVICE", id: board.deviceId, deviceId: board.deviceId };
      await this.card(subject, message.payload);
      await this.ram(subject, message.payload);
      await this.reset(subject, message);
    } catch (fell) {
      this.log.warn(`heartbeat notices of ${message.deviceId} not judged: ${String(fell)}`);
    }
  }

  /** A board that speaks again is not offline any longer: its work clears now, not at the next sweep. */
  @OnEvent(BOARD_EVENT.status)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    if (message.retained || message.payload.state !== "ONLINE") {
      return;
    }
    try {
      await this.items.clear(itemKey("BOARD_OFFLINE", message.deviceId));
    } catch (fell) {
      this.log.warn(`offline notice of ${message.deviceId} not cleared: ${String(fell)}`);
    }
  }

  /** The board's open work follows its owner: the last one's rows read moved, the new one is told (KEHOACH 10.6). */
  @OnEvent(DEVICE_HANDED_OVER)
  async onHandedOver(deviceId: string): Promise<void> {
    try {
      await this.items.regroupOpen({ deviceId });
    } catch (fell) {
      this.log.warn(`notices of ${deviceId} not regrouped: ${String(fell)}`);
    }
  }

  @OnEvent(ACCOUNT_LOCKED)
  async onLocked(locked: AccountLocked): Promise<void> {
    await this.notices.raise("ACCOUNT_LOCKED", { type: "USER", id: locked.userId }, { minutes: locked.minutes, at: locked.at.toISOString() });
  }

  private async card(subject: Subject, payload: HeartbeatPayload): Promise<void> {
    if (!payload.sd) {
      return;
    }
    const key = itemKey("BOARD_CARD", subject.id);
    const trouble = cardTrouble(payload.sd);
    if (!trouble) {
      await this.items.clear(key);
      return;
    }
    // The free space moves every heartbeat; the group hears again only when the trouble itself changes.
    const held = await this.db.noticeItem.findUnique({ where: { key }, select: { state: true, facts: true } });
    if (held?.state === "OPEN") {
      if ((held.facts as { problem?: string } | null)?.problem !== trouble.problem) {
        await this.items.restate(key, trouble);
      }
      return;
    }
    await this.items.open("BOARD_CARD", subject, { facts: trouble });
  }

  private async ram(subject: Subject, payload: HeartbeatPayload): Promise<void> {
    const minKib = Math.floor(payload.heapInternalMin / KIB);
    const key = itemKey("BOARD_RAM_LOW", subject.id);
    if (minKib >= this.ramFloorKib) {
      await this.items.clear(key);
      return;
    }
    await this.items.open("BOARD_RAM_LOW", subject, { facts: { minKib, floorKib: this.ramFloorKib } });
  }

  // A crash is told once per boot: the boot's start is the message's arrival less the board's uptime.
  private async reset(subject: Subject, message: BoardMessage<HeartbeatPayload>): Promise<void> {
    const reason = message.payload.resetReason;
    const bootMs = message.receivedAt.getTime() - message.payload.uptimeS * MS_PER_S;
    if (!reason || !CRASH_RESETS.has(reason) || message.receivedAt.getTime() - bootMs > RESET_NEWS_HOURS * MS_PER_HOUR) {
      return;
    }
    const told = await this.db.notification.count({
      where: { kind: "BOARD_RESET", deviceId: subject.id, createdAt: { gte: new Date(bootMs - BOOT_SLACK_MS) } },
    });
    if (told > 0) {
      return;
    }
    const bootAt = new Date(bootMs);
    await this.notices.raise("BOARD_RESET", subject, { reason, bootAt: bootAt.toISOString() }, { part: String(Math.floor(bootMs / MS_PER_MIN)) });
  }
}
