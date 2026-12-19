import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { randomInt } from "node:crypto";

import type { Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { deviceCmdSchema, type DeviceCmdPayload } from "../../common/generated/device_cmd.js";
import type { Feature } from "../../common/generated/features.js";
import type { EventPayload } from "../../common/generated/event.js";
import type { RecordPayload } from "../../common/generated/record.js";
import type { StatusPayload } from "../../common/generated/status.js";
import { CLOCK_WINDOW_S, NOTE_MAX_S } from "../../common/generated/vision.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS, type AuditAction } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { SpeakersService } from "../speakers/speakers.service.js";
import { DEVICE_HANDED_OVER } from "./devices.feed.js";
import { featuresOf } from "./features.js";
import type { CaptureMode, CaptureSentView, SentView, WebPinView } from "./dto/device.dto.js";

const MS_PER_S = 1000;
const S_PER_MIN = 60;
const CLOCK_KEY = "clock:window";
// Six digits the board's page asks for; 0 means no PIN to the board, so it is never drawn.
const PIN_MIN = 1;
const PIN_END = 1_000_000;
const PIN_DIGITS = 6;
// One capture order a board at a time (KEHOACH 10.6): the board refuses another while its camera is busy.
const CAPTURE_LOCK = "capture:";
const CAPTURE_HELD = "HELD";
const CAPTURE_REFUSALS = ["VISION_BUSY", "CAMERA_FAIL"];
// The board's word for web/pin kept in NVS, and its refusals of a setting (KEHOACH 10.7).
const PIN_KEPT = "WEB_PIN";
const CONFIG_REFUSALS = ["CONFIG_REFUSED", "CONFIG_NOT_SAVED"];
// The recovery app reports fw as recovery-<version> and takes no down/cmd (KEHOACH 7.6).
const RECOVERY_FW = "recovery-";

type CaptureAnswer = { taken: true; boot: number; seq: number } | { taken: false; code: string };
type ConfigAnswer = { kept: true } | { kept: false; code: string };
type Waiting<T> = Map<string, (answer: T | null) => void>;

function newPin(): string {
  return String(randomInt(PIN_MIN, PIN_END)).padStart(PIN_DIGITS, "0");
}

/** One-off orders to a board on down/cmd, and the clock every online board is handed (KEHOACH 3.19, 10.6). */
@Injectable()
export class BoardOps implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(BoardOps.name);
  private readonly answerMs: number;
  private readonly configMs: number;
  // The capture order each board answers next, by the board; the lock keeps one a board.
  private readonly answering: Waiting<CaptureAnswer> = new Map();
  // The new PIN each board is to confirm, one at a time a board.
  private readonly confirming: Waiting<ConfigAnswer> = new Map();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: PrismaService,
    private readonly redis: RedisService,
    private readonly mqtt: MqttService,
    private readonly audit: AuditService,
    private readonly speakers: SpeakersService,
    private readonly bus: EventEmitter2,
    config: ConfigService<Env, true>,
  ) {
    this.answerMs = config.get("CAPTURE_ANSWER_SECONDS", { infer: true }) * MS_PER_S;
    this.configMs = config.get("CONFIG_ANSWER_SECONDS", { infer: true }) * MS_PER_S;
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), CLOCK_WINDOW_S * MS_PER_S);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** A board that comes online gets this server's clock at once; the broker's kept copy at start counts, as in host/live.py.
   *  The recovery app takes neither: its ONLINE leaves both for the product firmware's. */
  @OnEvent(BOARD_EVENT.status)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    if (message.payload.state === "ONLINE" && !message.payload.fw?.startsWith(RECOVERY_FW)) {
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

  /** A new PIN for the board's page, which ends the sessions opened with the old one. It is kept only once the board says it
   *  wrote it (KEHOACH 10.7): a board offline or in its recovery app is refused, and one that does not confirm in
   *  CONFIG_ANSWER_SECONDS keeps the old PIN, which it is sent again. */
  async renewPin(deviceId: string, viewer: Viewer): Promise<WebPinView> {
    const device = await this.db.device.findUnique({
      where: { deviceId },
      select: { status: true, board: true, features: true, ownerId: true, online: true, fwVersion: true, webPin: true },
    });
    if (!device || device.status !== "ACTIVE") {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (!featuresOf(device).includes("board_page")) {
      throw new ConflictException("BOARD_NO_PAGE");
    }
    if (!device.ownerId) {
      throw new ConflictException("BOARD_NO_OWNER");
    }
    if (!device.online || device.fwVersion?.startsWith(RECOVERY_FW)) {
      throw new ConflictException("DEVICE_OFFLINE");
    }
    if (this.confirming.has(deviceId)) {
      throw new ConflictException("BOARD_BUSY");
    }
    const pin = newPin();
    const answer = this.waitFor(this.confirming, deviceId, this.configMs);
    try {
      await this.mqtt.send("cmd", deviceId, { op: "SET_CONFIG", key: "web/pin", value: Number(pin) });
    } catch (error) {
      answer.drop();
      throw error;
    }
    const heard = await answer.heard;
    if (heard?.kept) {
      await this.db.device.update({ where: { deviceId }, data: { webPin: pin, webPinSent: true } });
      await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.DEVICE_WEB_PIN, subject: AUDIT_SUBJECTS.DEVICE, subjectId: deviceId, meta: { kept: true } });
      return { pin, sent: true };
    }
    const code = heard?.code ?? "BOARD_NO_ANSWER";
    await this.restorePin(deviceId, device.webPin);
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.DEVICE_WEB_PIN, subject: AUDIT_SUBJECTS.DEVICE, subjectId: deviceId, meta: { kept: false, code } });
    throw new ConflictException(code);
  }

  // A board that wrote the new PIN after its wait ran out goes back to the one the web still shows.
  private async restorePin(deviceId: string, pin: string | null): Promise<void> {
    try {
      await this.mqtt.send("cmd", deviceId, { op: "SET_CONFIG", key: "web/pin", value: pin ? Number(pin) : 0 });
    } catch (error) {
      this.log.warn(`old page PIN for ${deviceId} not sent again: ${(error as Error).message}`);
    }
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

  /** Start the board's raw positioning log for minutes, or stop it with 0 (KEHOACH 3.20). */
  navLog(deviceId: string, minutes: number, viewer: Viewer): Promise<SentView> {
    const navLogS = minutes * S_PER_MIN;
    return this.order(deviceId, { op: "NAV_LOG", navLogS }, viewer, AUDIT_ACTIONS.DEVICE_NAV_LOG, { minutes }, "sensors");
  }

  /** Order a picture or a journal entry and wait for the board's answer; one capture order a board at a time (KEHOACH 10.6). */
  async capture(deviceId: string, mode: CaptureMode, viewer: Viewer): Promise<CaptureSentView> {
    const key = `${CAPTURE_LOCK}${deviceId}`;
    // A journal keeps the camera until its note is done, which may run NOTE_MAX_S past the picture.
    const heldMs = mode === "JOURNAL" ? NOTE_MAX_S * MS_PER_S + this.answerMs : this.answerMs;
    const locked = await this.redis.quick(async (client) => (await client.set(key, CAPTURE_HELD, "PX", heldMs, "NX")) ?? "TAKEN");
    if (locked === "TAKEN") {
      throw new ConflictException("VISION_BUSY");
    }
    if (locked === null) {
      this.log.warn(`capture for ${deviceId} sent without its lock: Redis did not answer`);
    }
    const answer = this.waitFor(this.answering, deviceId, this.answerMs);
    let sent: SentView;
    let heard: CaptureAnswer | null;
    try {
      sent = await this.order(deviceId, { op: "CAPTURE", captureMode: mode }, viewer, AUDIT_ACTIONS.DEVICE_CAPTURE, { mode }, "camera");
      heard = await answer.heard;
    } catch (error) {
      answer.drop();
      await this.redis.quick((client) => client.del(key));
      throw error;
    }
    if (heard === null) {
      return { ...sent, state: "WAITING" };
    }
    if (!heard.taken) {
      await this.redis.quick((client) => client.del(key));
      throw new ConflictException(heard.code);
    }
    if (mode === "JOURNAL") {
      await this.redis.quick((client) => client.set(key, `${heard.boot}:${heard.seq}`, "PX", heldMs, "XX"));
    } else {
      await this.redis.quick((client) => client.del(key));
    }
    return { ...sent, state: "TAKEN" };
  }

  // The board's next answer of one kind, or null after ms: a capture's picture or refusal, a setting kept or refused.
  private waitFor<T>(waiting: Waiting<T>, deviceId: string, ms: number): { heard: Promise<T | null>; drop: () => void } {
    let settle: (answer: T | null) => void = () => undefined;
    const heard = new Promise<T | null>((resolve) => {
      settle = resolve;
    });
    const finish = (answer: T | null): void => {
      clearTimeout(timer);
      if (waiting.get(deviceId) === finish) {
        waiting.delete(deviceId);
      }
      settle(answer);
    };
    const timer = setTimeout(() => finish(null), ms);
    waiting.set(deviceId, finish);
    return { heard, drop: () => finish(null) };
  }

  /** A board's picture or refusal answers the capture order waiting on it, and a setting kept or refused the new PIN. */
  @OnEvent(BOARD_EVENT.event)
  onBoardEvent(message: BoardMessage<EventPayload>): void {
    if (message.retained) {
      return;
    }
    const { kind, code, boot, captureSeq } = message.payload;
    const finish = this.answering.get(message.deviceId);
    if (finish && kind === "CAPTURE" && boot !== undefined && captureSeq !== undefined) {
      finish({ taken: true, boot, seq: captureSeq });
    } else if (finish && kind === "ERROR" && code && CAPTURE_REFUSALS.includes(code)) {
      finish({ taken: false, code });
    }
    const confirm = this.confirming.get(message.deviceId);
    if (confirm && kind === "CONFIG" && code === PIN_KEPT) {
      confirm({ kept: true });
    } else if (confirm && kind === "ERROR" && code && CONFIG_REFUSALS.includes(code)) {
      confirm({ kept: false, code });
    }
  }

  /** A journal entry's record comes once its note is done: the board's camera is free again. */
  @OnEvent(BOARD_EVENT.record)
  async onRecord(message: BoardMessage<RecordPayload>): Promise<void> {
    const { mode, boot, captureSeq } = message.payload.capture;
    if (mode !== "JOURNAL") {
      return;
    }
    const key = `${CAPTURE_LOCK}${message.deviceId}`;
    if ((await this.redis.quick((client) => client.get(key))) === `${boot}:${captureSeq}`) {
      await this.redis.quick((client) => client.del(key));
    }
  }

  /** Begin a guided journal entry on the board as its phrase would (KEHOACH 3.22). */
  startActivity(deviceId: string, key: string, viewer: Viewer): Promise<SentView> {
    return this.order(deviceId, { op: "START_ACTIVITY", activityId: key }, viewer, AUDIT_ACTIONS.DEVICE_ACTIVITY, { key }, "activities");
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
