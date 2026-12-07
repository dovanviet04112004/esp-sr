import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { randomInt } from "node:crypto";

import type { Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { deviceCmdSchema, type DeviceCmdPayload } from "../../common/generated/device_cmd.js";
import type { Feature } from "../../common/generated/features.js";
import type { StatusPayload } from "../../common/generated/status.js";
import { CLOCK_WINDOW_S } from "../../common/generated/vision.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS, type AuditAction } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { SpeakersService } from "../speakers/speakers.service.js";
import { DEVICE_HANDED_OVER } from "./devices.feed.js";
import { featuresOf } from "./features.js";
import type { CaptureMode, SentView, WebPinView } from "./dto/device.dto.js";

const MS_PER_S = 1000;
const CLOCK_KEY = "clock:window";
// Six digits the board's page asks for; 0 means no PIN to the board, so it is never drawn.
const PIN_MIN = 1;
const PIN_END = 1_000_000;
const PIN_DIGITS = 6;

function newPin(): string {
  return String(randomInt(PIN_MIN, PIN_END)).padStart(PIN_DIGITS, "0");
}

/** One-off orders to a board on down/cmd, and the clock every online board is handed (KEHOACH 3.19, 10.6). */
@Injectable()
export class BoardOps implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(BoardOps.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: PrismaService,
    private readonly redis: RedisService,
    private readonly mqtt: MqttService,
    private readonly audit: AuditService,
    private readonly speakers: SpeakersService,
    private readonly bus: EventEmitter2,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), CLOCK_WINDOW_S * MS_PER_S);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** A board that comes online gets this server's clock at once; the broker's kept copy at start counts, as in host/live.py. */
  @OnEvent(BOARD_EVENT.status)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    if (message.payload.state === "ONLINE") {
      await this.handClock(message.deviceId);
      await this.syncPin(message.deviceId, { online: true });
    }
  }

  /** Make the PIN of a board with a page follow its owner and tell the board (KEHOACH 10.7): one while it has an owner,
   *  none without. online: the board has just said ONLINE, so it is told again even when it was told before;
   *  handedOver: the owner changed, so an old PIN goes and the new owner gets one the last never saw. */
  async syncPin(deviceId: string, { online = false, handedOver = false } = {}): Promise<void> {
    if (handedOver) {
      await this.db.device.updateMany({ where: { deviceId, webPin: { not: null } }, data: { webPin: null, webPinSent: false } });
    }
    const page = await this.hasPage(deviceId);
    if (page) {
      await this.db.device.updateMany({
        where: { deviceId, status: "ACTIVE", ownerId: { not: null }, webPin: null },
        data: { webPin: newPin(), webPinSent: false },
      });
    }
    await this.db.device.updateMany({
      where: { deviceId, webPin: { not: null }, ...(page ? { OR: [{ ownerId: null }, { status: "PENDING" }] } : {}) },
      data: { webPin: null, webPinSent: false },
    });
    await this.sendPin(deviceId, online);
  }

  /** The board changed hands (KEHOACH 10.7): its history notes the owner from now, its PIN follows them, and the voices
   *  it holds go. Call once the row carries the new owner. */
  async handOver(deviceId: string): Promise<void> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { ownerId: true } });
    if (!device) {
      return;
    }
    await this.db.deviceOwnership.create({ data: { deviceId, ownerId: device.ownerId } });
    await this.syncPin(deviceId, { handedOver: true });
    await this.speakers.forget(deviceId);
    await this.bus.emitAsync(DEVICE_HANDED_OVER, deviceId);
  }

  /** A new PIN for the board's page, which ends the sessions opened with the old one. */
  async renewPin(deviceId: string, viewer: Viewer): Promise<WebPinView> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { status: true, board: true, features: true, ownerId: true } });
    if (!device || device.status !== "ACTIVE") {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (!featuresOf(device).includes("board_page")) {
      throw new ConflictException("BOARD_NO_PAGE");
    }
    if (!device.ownerId) {
      throw new ConflictException("BOARD_NO_OWNER");
    }
    const pin = newPin();
    await this.db.device.update({ where: { deviceId }, data: { webPin: pin, webPinSent: false } });
    const sent = await this.sendPin(deviceId);
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.DEVICE_WEB_PIN, subject: AUDIT_SUBJECTS.DEVICE, subjectId: deviceId, meta: { sent } });
    return { pin, sent };
  }

  // SET_CONFIG web/pin carries the PIN, 0 for none; down/cmd is not kept for an absent board, so it waits for the next
  // ONLINE. That message, not the row's online flag another listener is still writing, says the board is there.
  private async sendPin(deviceId: string, online = false): Promise<boolean> {
    const device = await this.db.device.findUnique({
      where: { deviceId },
      select: { status: true, board: true, features: true, online: true, webPin: true, webPinSent: true },
    });
    if (!device || device.status !== "ACTIVE" || !featuresOf(device).includes("board_page")) {
      return false;
    }
    if (!online && (!device.online || device.webPinSent)) {
      return device.webPinSent;
    }
    try {
      await this.mqtt.send("cmd", deviceId, { op: "SET_CONFIG", key: "web/pin", value: device.webPin ? Number(device.webPin) : 0 });
    } catch (error) {
      this.log.warn(`page PIN for ${deviceId} not sent: ${(error as Error).message}`);
      return false;
    }
    await this.db.device.updateMany({ where: { deviceId, webPin: device.webPin }, data: { webPinSent: true } });
    return true;
  }

  async capture(deviceId: string, mode: CaptureMode, viewer: Viewer): Promise<SentView> {
    return this.order(deviceId, { op: "CAPTURE", captureMode: mode }, viewer, AUDIT_ACTIONS.DEVICE_CAPTURE, { mode }, "camera");
  }

  async setTime(deviceId: string, viewer: Viewer): Promise<SentView> {
    return this.order(deviceId, { op: "SET_TIME", utcMs: Date.now() }, viewer, AUDIT_ACTIONS.DEVICE_SET_TIME, {});
  }

  /** The owner's volume from afar, through the server's SET_CONFIG path (KEHOACH 10.6). */
  async setVolume(deviceId: string, value: number, viewer: Viewer): Promise<SentView> {
    return this.order(deviceId, { op: "SET_CONFIG", key: "speak/volume", value }, viewer, AUDIT_ACTIONS.DEVICE_VOLUME, { value }, "speaker");
  }

  /** A Wi-Fi order from afar to a board with a page; the password, if any, goes to the board alone, never to the audit. */
  async wifi(deviceId: string, order: "SCAN" | "JOIN" | "FORGET", viewer: Viewer, ssid?: string, password?: string): Promise<SentView> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { board: true, features: true } });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (!featuresOf(device).includes("board_page")) {
      throw new ConflictException("BOARD_NO_PAGE");
    }
    const command: DeviceCmdPayload =
      order === "SCAN" ? { op: "WIFI_SCAN" } : order === "JOIN" ? { op: "WIFI_JOIN", ssid, ...(password ? { password } : {}) } : { op: "WIFI_FORGET", ssid };
    return this.order(deviceId, command, viewer, AUDIT_ACTIONS.DEVICE_WIFI, { order, ...(ssid ? { ssid } : {}) });
  }

  async setConfig(deviceId: string, key: string, value: number, viewer: Viewer): Promise<SentView> {
    return this.order(deviceId, { op: "SET_CONFIG", key, value }, viewer, AUDIT_ACTIONS.DEVICE_SET_CONFIG, { key, value });
  }

  private async order(
    deviceId: string,
    command: DeviceCmdPayload,
    viewer: Viewer,
    action: AuditAction,
    meta: Prisma.InputJsonObject,
    needs?: Feature,
  ): Promise<SentView> {
    const checked = deviceCmdSchema.safeParse(command);
    if (!checked.success) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: [...new Set(checked.error.issues.map((one) => String(one.path[0] ?? "op")))] });
    }
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { online: true, board: true, features: true } });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (needs && !featuresOf(device).includes(needs)) {
      throw new ConflictException("FEATURE_MISSING");
    }
    // down/cmd is neither retained nor queued for an absent board, so an order to one offline would vanish unseen.
    if (!device.online) {
      throw new ConflictException("DEVICE_OFFLINE");
    }
    await this.mqtt.send("cmd", deviceId, checked.data);
    await this.audit.record({ actorId: viewer.userId, action, subject: AUDIT_SUBJECTS.DEVICE, subjectId: deviceId, meta });
    return { sentAt: new Date().toISOString() };
  }

  private async hasPage(deviceId: string): Promise<boolean> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { board: true, features: true } });
    return device !== null && featuresOf(device).includes("board_page");
  }

  private async handClock(deviceId: string): Promise<void> {
    try {
      await this.mqtt.send("cmd", deviceId, { op: "SET_TIME", utcMs: Date.now() });
    } catch (error) {
      this.log.warn(`clock for ${deviceId} not sent: ${(error as Error).message}`);
    }
  }

  // Of several api instances one sends a window's clock: the lock lives one second less than the window.
  private async tick(): Promise<void> {
    const first = await this.redis.quick((client) => client.set(CLOCK_KEY, "1", "EX", CLOCK_WINDOW_S - 1, "NX"));
    if (first !== "OK") {
      return;
    }
    const boards = await this.db.device.findMany({ where: { online: true }, select: { deviceId: true } });
    for (const board of boards) {
      await this.handClock(board.deviceId);
    }
  }
}
