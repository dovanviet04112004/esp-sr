import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import type { Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { deviceCmdSchema, type DeviceCmdPayload } from "../../common/generated/device_cmd.js";
import type { StatusPayload } from "../../common/generated/status.js";
import { CLOCK_WINDOW_S } from "../../common/generated/vision.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS, type AuditAction } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import type { CaptureMode, SentView } from "./dto/device.dto.js";

const MS_PER_S = 1000;
const CLOCK_KEY = "clock:window";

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
    }
  }

  async capture(deviceId: string, mode: CaptureMode, viewer: Viewer): Promise<SentView> {
    return this.order(deviceId, { op: "CAPTURE", captureMode: mode }, viewer, AUDIT_ACTIONS.DEVICE_CAPTURE, { mode });
  }

  async setTime(deviceId: string, viewer: Viewer): Promise<SentView> {
    return this.order(deviceId, { op: "SET_TIME", utcMs: Date.now() }, viewer, AUDIT_ACTIONS.DEVICE_SET_TIME, {});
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
  ): Promise<SentView> {
    const checked = deviceCmdSchema.safeParse(command);
    if (!checked.success) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: [...new Set(checked.error.issues.map((one) => String(one.path[0] ?? "op")))] });
    }
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { online: true } });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    // down/cmd is neither retained nor queued for an absent board, so an order to one offline would vanish unseen.
    if (!device.online) {
      throw new ConflictException("DEVICE_OFFLINE");
    }
    await this.mqtt.send("cmd", deviceId, checked.data);
    await this.audit.record({ actorId: viewer.userId, action, subject: AUDIT_SUBJECTS.DEVICE, subjectId: deviceId, meta });
    return { sentAt: new Date().toISOString() };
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
