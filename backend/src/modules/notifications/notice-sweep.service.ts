import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { NoticeKind } from "@prisma/client";
import { Worker, type Job } from "bullmq";

import type { Env } from "../../config/env.schema.js";
import { PARTS_OUT, PrismaService, RECORD_ALONE } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { QUEUE_TOKEN, type Queues } from "../../queue/queue.module.js";
import { JOB, QUEUE } from "../../queue/queues.js";
import { itemKey, NoticeItemsService } from "./notice-items.service.js";
import { JOB_NEWS_HOURS, kebab } from "./notice-kinds.js";
import { NotificationsService } from "./notifications.service.js";
import { PushService, type NoticeFanoutJob, type NoticeGatherJob } from "./push.service.js";

const MS_PER_S = 1000;
const MS_PER_MIN = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
// A board whose sensors went quiet this long is offline, and its GPS is left to BOARD_OFFLINE.
const SENSORS_QUIET_MS = 10 * MS_PER_MIN;
const RETAIN_BATCH = 5000;
const SWEEP_SCHEDULE = "notices";
const RETAIN_SCHEDULE = "notices-retain";
const RETAIN_CRON = "40 2 * * *";
const REVIEW_QUEUE = "review";

type Gps = { deviceId: string; antennaOpen: boolean | null; fixAt: Date | null; firstAt: Date | null };

/** What no message wakes (KEHOACH 10.11): one BullMQ schedule for every api process opens work that is due, closes work
 *  whose condition is over, tells of jobs that ended and seats every open item's group again; each pass says a thing
 *  once, however often it runs. */
@Injectable()
export class NoticeSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(NoticeSweep.name);
  private readonly everyMs: number;
  private readonly prefix: string;
  private readonly zone: string;
  private readonly keepDays: number;
  private readonly offlineMs: number;
  private readonly gpsLostMs: number;
  private readonly reviewHours: number;
  private readonly stuckHours: number;
  private worker: Worker | undefined;

  constructor(
    private readonly db: PrismaService,
    private readonly redis: RedisService,
    private readonly items: NoticeItemsService,
    private readonly notices: NotificationsService,
    private readonly push: PushService,
    @Inject(QUEUE_TOKEN) private readonly queues: Queues,
    config: ConfigService<Env, true>,
  ) {
    this.everyMs = config.get("NOTICE_SWEEP_SECONDS", { infer: true }) * MS_PER_S;
    this.prefix = config.get("QUEUE_PREFIX", { infer: true });
    this.zone = config.get("APP_TIMEZONE", { infer: true });
    this.keepDays = config.get("NOTICE_KEEP_DAYS", { infer: true });
    this.offlineMs = config.get("NOTICE_OFFLINE_MINUTES", { infer: true }) * MS_PER_MIN;
    this.gpsLostMs = config.get("NOTICE_GPS_LOST_MINUTES", { infer: true }) * MS_PER_MIN;
    this.reviewHours = config.get("NOTICE_REVIEW_WAIT_HOURS", { infer: true });
    this.stuckHours = config.get("NOTICE_CAPTURE_STUCK_HOURS", { infer: true });
  }

  onApplicationBootstrap(): void {
    this.worker = new Worker(QUEUE.notify, (job) => this.run(job), {
      connection: this.redis.client,
      prefix: this.prefix,
      concurrency: 1,
    });
    this.worker.on("failed", (job, error) => this.log.warn(`notice ${job?.name ?? "job"} failed: ${error.message}`));
    // Not awaited: with Redis down the call waits for it, and the api must still start.
    void this.queues[QUEUE.notify]
      .upsertJobScheduler(SWEEP_SCHEDULE, { every: this.everyMs }, { name: JOB.sweep })
      .catch((error: Error) => this.log.warn(`the notice sweep was not scheduled: ${error.message}`));
    void this.queues[QUEUE.notify]
      .upsertJobScheduler(RETAIN_SCHEDULE, { pattern: RETAIN_CRON, tz: this.zone }, { name: JOB.retain })
      .catch((error: Error) => this.log.warn(`the notice retention was not scheduled: ${error.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }

  private async run(job: Job): Promise<void> {
    switch (job.name) {
      case JOB.retain:
        await this.retain();
        return;
      case JOB.noticeFanout:
        await this.push.fanOut(job.data as NoticeFanoutJob);
        return;
      case JOB.noticeGather:
        await this.push.gather(job.data as NoticeGatherJob);
        return;
      default:
        await this.sweep();
    }
  }

  /** One pass at now; a step that fails is logged and the next one still runs. */
  async sweep(now = new Date()): Promise<void> {
    const steps: [string, () => Promise<void>][] = [
      ["offline boards", () => this.offline(now)],
      ["GPS", () => this.gps(now)],
      ["boards waiting", () => this.pending()],
      ["stuck captures", () => this.stuck(now)],
      ["samples waiting", () => this.review(now)],
      ["recording work", () => this.works()],
      ["finished jobs", () => this.jobs(now)],
      ["groups", () => this.items.regroupOpen()],
    ];
    for (const [name, step] of steps) {
      try {
        await step();
      } catch (fell) {
        this.log.warn(`notice sweep of ${name} failed: ${String(fell)}`);
      }
    }
  }

  /** Rows read, or of work closed, more than NOTICE_KEEP_DAYS ago go, a batch at a time; open work and its rows stay. */
  async retain(now = new Date()): Promise<{ rows: number; items: number }> {
    const cut = new Date(now.getTime() - this.keepDays * MS_PER_DAY);
    let rows = 0;
    for (;;) {
      const gone = await this.db.$executeRaw`
        DELETE FROM "Notification" WHERE "id" IN (
          SELECT n."id" FROM "Notification" n LEFT JOIN "NoticeItem" i ON i."id" = n."itemId"
           WHERE (i."id" IS NULL AND COALESCE(n."readAt", n."archivedAt") < ${cut})
              OR (i."state" <> 'OPEN' AND i."closedAt" < ${cut})
           LIMIT ${RETAIN_BATCH})`;
      rows += gone;
      if (gone < RETAIN_BATCH) {
        break;
      }
    }
    const items = await this.db.$executeRaw`
      DELETE FROM "NoticeItem" i
       WHERE i."state" <> 'OPEN' AND i."closedAt" < ${cut} AND NOT EXISTS (SELECT 1 FROM "Notification" n WHERE n."itemId" = i."id")`;
    return { rows, items };
  }

  // Boards taken in, silent past the threshold; one that speaks again clears at once in BoardNotices, here at the latest.
  private async offline(now: Date): Promise<void> {
    const before = new Date(now.getTime() - this.offlineMs);
    const down = await this.db.device.findMany({
      where: { status: "ACTIVE", online: false, lastSeenAt: { lt: before } },
      select: { deviceId: true, lastSeenAt: true },
    });
    for (const board of down) {
      await this.items.open("BOARD_OFFLINE", { type: "DEVICE", id: board.deviceId, deviceId: board.deviceId }, { facts: { since: board.lastSeenAt?.toISOString() ?? now.toISOString() } });
    }
    const held = await this.current("BOARD_OFFLINE");
    const back = await this.db.device.findMany({
      where: { deviceId: { in: held.map((one) => one.deviceId) }, OR: [{ online: true }, { status: { not: "ACTIVE" } }] },
      select: { deviceId: true },
    });
    for (const board of back) {
      await this.items.clear(itemKey("BOARD_OFFLINE", board.deviceId));
    }
  }

  // A board still reporting whose antenna is open, or that has had no position for the threshold (KEHOACH 10.11).
  private async gps(now: Date): Promise<void> {
    const since = new Date(now.getTime() - this.gpsLostMs);
    const lookback = new Date(now.getTime() - 2 * this.gpsLostMs);
    const boards = await this.db.$queryRaw<Gps[]>`
      SELECT s."deviceId",
             (s."sensors"->'gps'->>'antennaOpen')::boolean AS "antennaOpen",
             (SELECT max(r."at") FROM "SensorReading" r WHERE r."deviceId" = s."deviceId" AND r."hasFix" AND r."at" >= ${lookback}) AS "fixAt",
             (SELECT min(r."at") FROM "SensorReading" r WHERE r."deviceId" = s."deviceId" AND r."at" >= ${lookback}) AS "firstAt"
        FROM "DeviceSnapshot" s JOIN "Device" d ON d."deviceId" = s."deviceId"
       WHERE d."status" = 'ACTIVE' AND s."sensorsAt" >= ${new Date(now.getTime() - SENSORS_QUIET_MS)} AND s."sensors"->'gps' IS NOT NULL`;
    for (const board of boards) {
      const key = itemKey("BOARD_GPS", board.deviceId);
      const subject = { type: "DEVICE" as const, id: board.deviceId, deviceId: board.deviceId };
      const lost = (board.fixAt === null || board.fixAt < since) && board.firstAt !== null && board.firstAt <= since;
      if (board.antennaOpen || lost) {
        const facts = { problem: board.antennaOpen ? "ANTENNA_OPEN" : "NO_FIX", since: (board.fixAt ?? board.firstAt ?? now).toISOString() };
        if (!(await this.items.open("BOARD_GPS", subject, { facts }))) {
          await this.items.restate(key, facts);
        }
      } else if (board.fixAt !== null && board.fixAt >= since) {
        await this.items.clear(key);
      }
    }
  }

  // A board on the broker that is not in the registry waits for staff; one taken in closes its work.
  private async pending(): Promise<void> {
    const waiting = await this.db.device.findMany({ where: { status: "PENDING" }, select: { deviceId: true } });
    for (const board of waiting) {
      await this.items.open("BOARD_PENDING", { type: "DEVICE", id: board.deviceId, deviceId: board.deviceId });
    }
    const taken = await this.db.noticeItem.findMany({ where: { kind: "BOARD_PENDING", state: "OPEN", device: { is: { status: "ACTIVE" } } }, select: { key: true } });
    for (const one of taken) {
      await this.items.close(one.key, { state: "DONE", outcome: "ACCEPTED" });
    }
  }

  // A capture or a board sample whose record came long ago while a file of it has not (KEHOACH 10.6).
  private async stuck(now: Date): Promise<void> {
    const before = new Date(now.getTime() - this.stuckHours * MS_PER_HOUR);
    const stuck = await this.db.$queryRaw<{ deviceId: string; count: number }[]>`
      SELECT w."deviceId", count(*)::int AS count
        FROM (
          SELECT c."deviceId" FROM "Capture" c WHERE c."receivedAt" < ${before} AND ${PARTS_OUT}
          UNION ALL
          SELECT a."deviceId" FROM "CaptureArrival" a WHERE a."receivedAt" < ${before} AND ${RECORD_ALONE}
        ) w JOIN "Device" d ON d."deviceId" = w."deviceId"
       WHERE d."status" = 'ACTIVE'
       GROUP BY w."deviceId"`;
    for (const one of stuck) {
      const facts = { count: one.count, hours: this.stuckHours };
      if (!(await this.items.open("CAPTURE_STUCK", { type: "DEVICE", id: one.deviceId, deviceId: one.deviceId }, { facts }))) {
        await this.items.restate(itemKey("CAPTURE_STUCK", one.deviceId), facts);
      }
    }
    const still = new Set(stuck.map((one) => one.deviceId));
    for (const one of await this.current("CAPTURE_STUCK")) {
      if (!still.has(one.deviceId)) {
        await this.items.clear(one.key);
      }
    }
  }

  // The review queue is one piece of work: open while a sample waits past the threshold, done once none does.
  private async review(now: Date): Promise<void> {
    const before = new Date(now.getTime() - this.reviewHours * MS_PER_HOUR);
    const [waiting, old] = await Promise.all([
      this.db.sample.count({ where: { status: "REVIEW" } }),
      this.db.sample.count({ where: { status: "REVIEW", createdAt: { lt: before } } }),
    ]);
    const key = itemKey("SAMPLES_WAITING", REVIEW_QUEUE);
    if (old === 0) {
      await this.items.clear(key, { state: "DONE", outcome: "COMPLETED" });
      return;
    }
    const facts = { count: waiting, hours: this.reviewHours };
    if (!(await this.items.open("SAMPLES_WAITING", { type: "QUEUE", id: REVIEW_QUEUE }, { facts }))) {
      await this.items.restate(key, facts);
    }
  }

  // Work given to an owned board has its owner's item; work closed by any path expires it (KEHOACH 10.7).
  private async works(): Promise<void> {
    const ended = await this.db.$queryRaw<{ key: string }[]>`
      SELECT i."key" FROM "NoticeItem" i JOIN "BoardWork" w ON w."id" = i."subjectId"
       WHERE i."kind" = 'SAMPLE_REQUEST' AND i."state" = 'OPEN' AND w."closedAt" IS NOT NULL`;
    for (const one of ended) {
      await this.items.close(one.key, { state: "EXPIRED" });
    }
    const open = await this.db.$queryRaw<{ id: string; deviceId: string; phrases: number; near: number; styles: number; takes: number }[]>`
      SELECT w."id", w."deviceId", cardinality(w."phraseIds") AS phrases, cardinality(w."nearIds") AS near, cardinality(w."styles") AS styles, w."takes"
        FROM "BoardWork" w JOIN "Device" d ON d."deviceId" = w."deviceId"
       WHERE w."closedAt" IS NULL AND d."status" = 'ACTIVE' AND d."ownerId" IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM "NoticeItem" i WHERE i."key" = 'sample-request:' || w."id")`;
    for (const work of open) {
      // Each look-alike of the wake word is read once (KEHOACH 10.7).
      const perPerson = work.phrases * work.styles * work.takes + work.near;
      await this.items.open(
        "SAMPLE_REQUEST",
        { type: "WORK", id: work.id, deviceId: work.deviceId },
        { facts: { phrases: work.phrases, styles: work.styles, takes: work.takes, perPerson } },
      );
    }
  }

  // A run ended DONE goes to who started it, FAILED to all staff; a cancel was somebody's own hand (KEHOACH 10.11).
  private async jobs(now: Date): Promise<void> {
    const from = new Date(now.getTime() - JOB_NEWS_HOURS * MS_PER_HOUR);
    const [chains, jobs] = await Promise.all([
      this.db.chain.findMany({ where: { status: { in: ["DONE", "FAILED"] }, finishedAt: { gte: from } }, select: { id: true, chain: true, status: true, createdById: true } }),
      this.db.job.findMany({
        where: { chainId: null, status: { in: ["DONE", "FAILED"] }, finishedAt: { gte: from } },
        select: { id: true, goal: true, status: true, createdById: true },
      }),
    ]);
    const ended = [
      ...chains.map((one) => ({ subject: { type: "CHAIN" as const, id: one.id }, name: one.chain, status: one.status, creatorId: one.createdById })),
      ...jobs.map((one) => ({ subject: { type: "JOB" as const, id: one.id }, name: one.goal, status: one.status, creatorId: one.createdById })),
    ];
    for (const one of ended) {
      await this.notices.raise(one.status === "DONE" ? "JOB_DONE" : "JOB_FAILED", one.subject, { name: one.name }, { creatorId: one.creatorId });
    }
  }

  // The work a recurring kind holds under each board's own key, open or closed by hand and not yet moved aside.
  private current(kind: NoticeKind): Promise<{ key: string; deviceId: string }[]> {
    return this.db.$queryRaw<{ key: string; deviceId: string }[]>`
      SELECT "key", "deviceId" FROM "NoticeItem"
       WHERE "kind" = ${kind}::"NoticeKind" AND "deviceId" IS NOT NULL AND "key" = ${`${kebab(kind)}:`} || "deviceId"`;
  }
}
