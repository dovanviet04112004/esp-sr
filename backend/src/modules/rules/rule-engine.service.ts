import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import type { Device, Prisma, Rule, RuleTrigger } from "@prisma/client";
import { Worker } from "bullmq";

import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import type { SensorsPayload } from "../../common/generated/sensors.js";
import type { StatusPayload } from "../../common/generated/status.js";
import { dayWindow } from "../../common/local-day.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { QUEUE_TOKEN, type Queues } from "../../queue/queue.module.js";
import { JOB, QUEUE } from "../../queue/queues.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { CAPTURE_STORED } from "../captures/capture-intake.service.js";
import { BoardOps } from "../devices/board-ops.service.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { HEARTBEAT_TRIGGERS, SENSOR_TRIGGERS, SWEPT_TRIGGERS, type RuleParams } from "./rule-params.js";

const MS_PER_S = 1000;
const MS_PER_MIN = 60_000;
const MS_PER_HOUR = 3_600_000;
const E7 = 1e7;
const TENTHS = 10;
const KIB = 1024;
// An OTA result that is no failure: none tried, or the last one went through.
const OTA_FINE = new Set(["NONE", "OK"]);
const PERMILLE = 1000;
const EARTH_M = 6_371_000;
const DEG = Math.PI / 180;
// A failed job older than this is history, not news, when a rule first sweeps.
const JOB_NEWS_MS = 24 * MS_PER_HOUR;
const SCHEDULE = "rules";

type Board = Pick<Device, "deviceId" | "ownerId">;
type Detail = Prisma.InputJsonObject;

function metresBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const x = (lon2 - lon1) * DEG * Math.cos(((lat1 + lat2) / 2) * DEG);
  const y = (lat2 - lat1) * DEG;
  return Math.hypot(x, y) * EARTH_M;
}

/** Day and HH:MM of zone at an instant, as the rules read the clock (KEHOACH 10.11). */
function localClock(at: Date, zone: string): { day: string; hhmm: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(at);
  const read = (type: string) => parts.find((one) => one.type === type)?.value ?? "00";
  const hour = Number(read("hour")) % 24;
  return { day: `${read("year")}-${read("month")}-${read("day")}`, hhmm: `${String(hour).padStart(2, "0")}:${read("minute")}`, hour };
}

/** Whether hhmm falls in [from, to); a window whose end comes first runs across midnight. */
function within(hhmm: string, from: string, to: string): boolean {
  return from <= to ? hhmm >= from && hhmm < to : hhmm >= from || hhmm < to;
}

/** Judges the reminder rules and acts on them (KEHOACH 10.11): board reports as they come, the rest on a BullMQ sweep. A
 *  rule and its subject fire at most once a cooldown, under a lock so two api processes never fire the same pair. */
@Injectable()
export class RuleEngine implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(RuleEngine.name);
  private readonly zone: string;
  private readonly everyMs: number;
  private readonly prefix: string;
  private worker: Worker | undefined;

  constructor(
    private readonly db: PrismaService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
    private readonly boards: BoardOps,
    private readonly audit: AuditService,
    @Inject(QUEUE_TOKEN) private readonly queues: Queues,
    config: ConfigService<Env, true>,
  ) {
    this.zone = config.get("APP_TIMEZONE", { infer: true });
    this.everyMs = config.get("RULES_SWEEP_SECONDS", { infer: true }) * MS_PER_S;
    this.prefix = config.get("QUEUE_PREFIX", { infer: true });
  }

  onApplicationBootstrap(): void {
    this.worker = new Worker(QUEUE.rules, () => this.sweep(), { connection: this.redis.client, prefix: this.prefix, concurrency: 1 });
    this.worker.on("failed", (_job, error) => this.log.warn(`rules sweep failed: ${error.message}`));
    // Not awaited: with Redis down the call waits for it, and the api must still start.
    void this.queues[QUEUE.rules]
      .upsertJobScheduler(SCHEDULE, { every: this.everyMs }, { name: JOB.sweep })
      .catch((error: Error) => this.log.warn(`the rules schedule was not set: ${error.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }

  @OnEvent(BOARD_EVENT.sensors)
  async onSensors(message: BoardMessage<SensorsPayload>): Promise<void> {
    try {
      const board = await this.activeBoard(message.deviceId);
      if (!board) {
        return;
      }
      for (const rule of await this.rulesFor(board, SENSOR_TRIGGERS)) {
        const detail = this.sensed(rule, message.payload, message.receivedAt);
        if (detail) {
          await this.fire(rule, board.deviceId, board.deviceId, detail, false, message.receivedAt);
        }
      }
    } catch (error) {
      this.log.warn(`sensor rules of ${message.deviceId} not judged: ${(error as Error).message}`);
    }
  }

  @OnEvent(BOARD_EVENT.heartbeat)
  async onHeartbeat(message: BoardMessage<HeartbeatPayload>): Promise<void> {
    try {
      const board = await this.activeBoard(message.deviceId);
      if (!board) {
        return;
      }
      for (const rule of await this.rulesFor(board, HEARTBEAT_TRIGGERS)) {
        const detail = this.beaten(rule, message.payload);
        if (detail) {
          await this.fire(rule, board.deviceId, board.deviceId, detail, false, message.receivedAt);
        }
      }
    } catch (error) {
      this.log.warn(`heartbeat rules of ${message.deviceId} not judged: ${(error as Error).message}`);
    }
  }

  // A board repeats its last OTA result on every start, so one failure of one firmware fires once.
  @OnEvent(BOARD_EVENT.status)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    const result = message.payload.lastOtaResult;
    if (message.payload.state !== "ONLINE" || !result || OTA_FINE.has(result)) {
      return;
    }
    try {
      const board = await this.activeBoard(message.deviceId);
      if (!board) {
        return;
      }
      const fw = message.payload.fw ?? "";
      for (const rule of await this.rulesFor(board, ["OTA_FAILED"])) {
        await this.fire(rule, `${board.deviceId}:${result}:${fw}`, board.deviceId, { result, fw }, true, message.receivedAt);
      }
    } catch (error) {
      this.log.warn(`OTA rules of ${message.deviceId} not judged: ${(error as Error).message}`);
    }
  }

  @OnEvent(CAPTURE_STORED)
  async onCapture(captureId: string): Promise<void> {
    try {
      const capture = await this.db.capture.findUnique({ where: { id: captureId }, include: { detections: true } });
      const board = capture ? await this.activeBoard(capture.deviceId) : null;
      if (!capture || !board) {
        return;
      }
      for (const rule of await this.rulesFor(board, ["DETECTION"])) {
        const { className, minScore } = rule.params as RuleParams<"DETECTION">;
        const best = Math.max(-1, ...capture.detections.filter((one) => one.name === className).map((one) => one.scorePermille));
        if (best >= minScore * PERMILLE) {
          await this.fire(rule, board.deviceId, board.deviceId, { captureId, className, score: best / PERMILLE, minScore }, false, new Date());
        }
      }
    } catch (error) {
      this.log.warn(`detection rules of capture ${captureId} not judged: ${(error as Error).message}`);
    }
  }

  /** One pass over the rules nothing arrives to wake: offline boards, failed jobs, samples waiting, silent days. */
  async sweep(now = new Date()): Promise<void> {
    const rules = await this.db.rule.findMany({ where: { active: true, trigger: { in: SWEPT_TRIGGERS } } });
    for (const rule of rules) {
      try {
        await this.swept(rule, now);
      } catch (error) {
        this.log.warn(`rule ${rule.id} not swept: ${(error as Error).message}`);
      }
    }
  }

  private async swept(rule: Rule, now: Date): Promise<void> {
    if (rule.trigger === "DEVICE_OFFLINE") {
      const { minutes } = rule.params as RuleParams<"DEVICE_OFFLINE">;
      const since = new Date(now.getTime() - minutes * MS_PER_MIN);
      for (const board of await this.boardsOf(rule, { online: false, lastSeenAt: { lt: since } })) {
        await this.fire(rule, board.deviceId, board.deviceId, { minutes, lastSeenAt: board.lastSeenAt?.toISOString() ?? null }, false, now);
      }
      return;
    }
    if (rule.trigger === "CAPTURE_STUCK") {
      const { hours } = rule.params as RuleParams<"CAPTURE_STUCK">;
      const before = new Date(now.getTime() - hours * MS_PER_HOUR);
      // A record whose capture is not written yet still waits for parts the board must send again.
      const stuck = await this.db.$queryRaw<{ deviceId: string; count: number }[]>`
        SELECT a."deviceId", count(*)::int AS count FROM "CaptureArrival" a
         WHERE a."kind" = 'RECORD' AND a."receivedAt" < ${before}
           AND NOT EXISTS (SELECT 1 FROM "Capture" c WHERE c."deviceId" = a."deviceId" AND c."boot" = a."boot" AND c."captureSeq" = a."captureSeq")
         GROUP BY a."deviceId"`;
      const inScope = new Set((await this.boardsOf(rule, { deviceId: { in: stuck.map((one) => one.deviceId) } })).map((one) => one.deviceId));
      for (const one of stuck.filter((row) => inScope.has(row.deviceId))) {
        await this.fire(rule, one.deviceId, one.deviceId, { hours, count: one.count }, false, now);
      }
      return;
    }
    if (rule.trigger === "JOB_FAILED") {
      const from = new Date(Math.max(rule.createdAt.getTime(), now.getTime() - JOB_NEWS_MS));
      const jobs = await this.db.job.findMany({ where: { status: "FAILED", finishedAt: { gte: from } }, select: { id: true, goal: true, reason: true } });
      for (const job of jobs) {
        await this.fire(rule, `job:${job.id}`, null, { jobId: job.id, goal: job.goal, reason: job.reason }, true, now);
      }
      return;
    }
    if (rule.trigger === "SAMPLES_WAITING") {
      const { hours } = rule.params as RuleParams<"SAMPLES_WAITING">;
      const waiting = await this.db.sample.count({ where: { status: "REVIEW", createdAt: { lt: new Date(now.getTime() - hours * MS_PER_HOUR) } } });
      if (waiting > 0) {
        await this.fire(rule, "samples", null, { hours, count: waiting }, false, now);
      }
      return;
    }
    const { hour } = rule.params as RuleParams<"DAILY_SILENT">;
    const clock = localClock(now, this.zone);
    if (clock.hour < hour) {
      return;
    }
    const midnight = dayWindow(clock.day, this.zone).from;
    for (const board of await this.boardsOf(rule, {})) {
      const heard = await this.db.deviceSnapshot.findUnique({ where: { deviceId: board.deviceId }, select: { heartbeatAt: true } });
      if (!heard?.heartbeatAt || heard.heartbeatAt < midnight) {
        const detail = { day: clock.day, hour, heartbeatAt: heard?.heartbeatAt?.toISOString() ?? null };
        await this.fire(rule, `${board.deviceId}:${clock.day}`, board.deviceId, detail, true, now);
      }
    }
  }

  /** The detail a heartbeat gives a rule when it fires it, or null. */
  private beaten(rule: Rule, payload: HeartbeatPayload): Detail | null {
    switch (rule.trigger) {
      case "DROPS_ABOVE": {
        const { count } = rule.params as RuleParams<"DROPS_ABOVE">;
        const total = payload.framesDropped + payload.eventsDropped;
        return total > count ? { framesDropped: payload.framesDropped, eventsDropped: payload.eventsDropped, total, count } : null;
      }
      case "RAM_LOW": {
        const { kib } = rule.params as RuleParams<"RAM_LOW">;
        const minKib = Math.floor(payload.heapInternalMin / KIB);
        return minKib < kib ? { minKib, kib } : null;
      }
      case "RSSI_WEAK": {
        const { dbm } = rule.params as RuleParams<"RSSI_WEAK">;
        return payload.rssiDbm !== undefined && payload.rssiDbm < dbm ? { rssiDbm: payload.rssiDbm, dbm } : null;
      }
      default:
        return null;
    }
  }

  /** The detail a sensor report gives a rule when it fires it, or null. */
  private sensed(rule: Rule, payload: SensorsPayload, at: Date): Detail | null {
    const { gps, ir, motion, adc } = payload;
    switch (rule.trigger) {
      case "GPS_LOST":
        return gps.hasFix ? null : { satellites: gps.satellites, inView: gps.inView };
      case "ANTENNA_OPEN":
        return gps.antennaOpen ? { satellites: gps.satellites } : null;
      case "TEMP_ABOVE": {
        const { celsius } = rule.params as RuleParams<"TEMP_ABOVE">;
        const tempC = motion ? motion.tempCE1 / TENTHS : null;
        return tempC !== null && tempC > celsius ? { tempC, celsius } : null;
      }
      case "ADC_ABOVE": {
        const { channel, mv } = rule.params as RuleParams<"ADC_ABOVE">;
        const valueMv = adc?.channelsMv[channel];
        return valueMv !== undefined && valueMv > mv ? { channel, valueMv, mv } : null;
      }
      case "IR_ACTIVE": {
        const { from, to } = rule.params as RuleParams<"IR_ACTIVE">;
        const clock = localClock(at, this.zone);
        return ir.active && within(clock.hhmm, from, to) ? { at: clock.hhmm, from, to } : null;
      }
      case "GEOFENCE_EXIT": {
        const { lat, lon, radiusM } = rule.params as RuleParams<"GEOFENCE_EXIT">;
        if (!gps.hasFix) {
          return null;
        }
        const distanceM = Math.round(metresBetween(lat, lon, gps.latE7 / E7, gps.lonE7 / E7));
        return distanceM > radiusM ? { distanceM, radiusM, lat: gps.latE7 / E7, lon: gps.lonE7 / E7 } : null;
      }
      default:
        return null;
    }
  }

  private async activeBoard(deviceId: string): Promise<Board | null> {
    return this.db.device.findFirst({ where: { deviceId, status: "ACTIVE" }, select: { deviceId: true, ownerId: true } });
  }

  // The active rules of these triggers whose scope takes in the board. A USER's rule answers only for a board they own
  // now, so a board handed on stops telling, or photographing for, its last owner (KEHOACH 10.7).
  private rulesFor(board: Board, triggers: RuleTrigger[]): Promise<Rule[]> {
    return this.db.rule.findMany({
      where: {
        active: true,
        trigger: { in: triggers },
        OR: [
          { scope: "ALL" },
          { scope: "DEVICE", deviceId: board.deviceId },
          { scope: "GROUP", group: { members: { some: { deviceId: board.deviceId } } } },
          ...(board.ownerId ? [{ scope: "OWNER" as const, ownerId: board.ownerId }] : []),
        ],
        AND: [{ OR: [{ createdBy: { role: { not: "USER" } } }, ...(board.ownerId ? [{ createdById: board.ownerId }] : [])] }],
      },
    });
  }

  private async boardsOf(rule: Rule, extra: Prisma.DeviceWhereInput): Promise<Pick<Device, "deviceId" | "lastSeenAt">[]> {
    const scope: Prisma.DeviceWhereInput =
      rule.scope === "ALL"
        ? {}
        : rule.scope === "GROUP"
          ? { groups: { some: { groupId: rule.groupId ?? "" } } }
          : rule.scope === "OWNER"
            ? { ownerId: rule.ownerId ?? "" }
            : { deviceId: rule.deviceId ?? "" };
    const maker = await this.db.user.findUnique({ where: { id: rule.createdById }, select: { role: true } });
    const theirs: Prisma.DeviceWhereInput = maker?.role === "USER" ? { ownerId: rule.createdById } : {};
    return this.db.device.findMany({
      where: { status: "ACTIVE", AND: [scope, theirs, extra] },
      select: { deviceId: true, lastSeenAt: true },
    });
  }

  /** Fire a rule for a subject unless it fired within its cooldown, or ever, for a subject that happens once. */
  private async fire(rule: Rule, subject: string, deviceId: string | null, detail: Detail, once: boolean, now: Date): Promise<boolean> {
    const quietSince = new Date(now.getTime() - rule.cooldownMin * MS_PER_MIN);
    const fired = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${rule.id}:${subject}`}))`;
      const last = await tx.ruleFire.findFirst({ where: { ruleId: rule.id, subject }, orderBy: { firedAt: "desc" }, select: { firedAt: true } });
      if (last && (once || last.firedAt > quietSince)) {
        return false;
      }
      await tx.ruleFire.create({ data: { ruleId: rule.id, subject, deviceId, detail, firedAt: now } });
      return true;
    });
    if (!fired) {
      return false;
    }
    let sent: string | null = null;
    if (rule.action === "CAPTURE" && deviceId) {
      sent = await this.boards
        .capture(deviceId, "PHOTO", { userId: rule.createdById, role: "ADMIN", sessionId: `rule:${rule.id}` })
        .then(() => "SENT")
        .catch((error: Error) => error.message);
    }
    await this.notifications.tell({
      userId: rule.createdById,
      level: rule.action === "TODO" ? "TODO" : "INFO",
      ruleId: rule.id,
      deviceId,
      detail: { ...detail, ...(sent ? { capture: sent } : {}) },
    });
    await this.audit.record({
      actorId: rule.createdById,
      action: AUDIT_ACTIONS.RULE_FIRE,
      subject: AUDIT_SUBJECTS.RULE,
      subjectId: rule.id,
      meta: { subject, deviceId, ...(sent ? { capture: sent } : {}) },
    });
    return true;
  }
}
