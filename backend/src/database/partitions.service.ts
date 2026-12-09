import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { Worker } from "bullmq";

import type { Env } from "../config/env.schema.js";
import { QUEUE_TOKEN, type Queues } from "../queue/queue.module.js";
import { JOB, QUEUE } from "../queue/queues.js";
import { PrismaService } from "./prisma.service.js";
import { RedisService } from "./redis.service.js";

const MS_PER_S = 1000;
const MS_PER_DAY = 86_400_000;
// One schedule in Redis however many api processes run.
const SCHEDULE = "keep";
const PART = /_p(\d{4})(\d{2})$/;

/** The tables split by month, the time column their partitions follow, and the setting that says how long they keep. */
export const GROWING = [
  { table: "Telemetry", column: "minute", keep: "TELEMETRY_KEEP_DAYS" },
  { table: "DeviceEvent", column: "receivedAt", keep: "EVENT_KEEP_DAYS" },
  { table: "SensorReading", column: "at", keep: "SENSOR_KEEP_DAYS" },
  { table: "TrackPoint", column: "at", keep: "SENSOR_KEEP_DAYS" },
] as const;

export type GrowingTable = (typeof GROWING)[number]["table"];

export interface TableKeep {
  table: GrowingTable;
  keepDays: number;
  months: number;
  /** YYYY-MM of the oldest month still held */
  oldest: string | null;
  /** Whether next month's partition is there before its first row arrives */
  nextMonth: boolean;
}

export interface Kept {
  table: GrowingTable;
  made: number;
  dropped: number;
  deleted: number;
}

// A UTC instant as a timestamp(3) without zone, how Prisma stores them.
function utc(at: Date): string {
  return at.toISOString().replace("T", " ").replace("Z", "");
}

function monthStart(at: Date, ahead = 0): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + ahead, 1));
}

function partName(table: string, at: Date): string {
  return `${table}_p${at.getUTCFullYear()}${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The growing tables of KEHOACH 10.5 bounded: this month's and next month's partitions made ahead, whole expired months
 *  dropped, the expired rows of the month across the keep mark deleted; a BullMQ repeat job does it every
 *  KEEP_SWEEP_SECONDS, and once at boot. */
@Injectable()
export class PartitionsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PartitionsService.name);
  private readonly keepDays: Record<GrowingTable, number>;
  private readonly everyMs: number;
  private readonly prefix: string;
  private worker: Worker | undefined;

  constructor(
    private readonly db: PrismaService,
    private readonly redis: RedisService,
    @Inject(QUEUE_TOKEN) private readonly queues: Queues,
    config: ConfigService<Env, true>,
  ) {
    this.keepDays = Object.fromEntries(GROWING.map((one) => [one.table, config.get(one.keep, { infer: true })])) as Record<
      GrowingTable,
      number
    >;
    this.everyMs = config.get("KEEP_SWEEP_SECONDS", { infer: true }) * MS_PER_S;
    this.prefix = config.get("QUEUE_PREFIX", { infer: true });
  }

  onApplicationBootstrap(): void {
    this.worker = new Worker(QUEUE.keep, () => this.keep(), { connection: this.redis.client, prefix: this.prefix, concurrency: 1 });
    this.worker.on("failed", (_job, error) => this.log.warn(`keeping the growing tables failed: ${error.message}`));
    // Not awaited: with Redis down the call waits for it, and the api must still start to report Redis down.
    void this.queues[QUEUE.keep]
      .upsertJobScheduler(SCHEDULE, { every: this.everyMs }, { name: JOB.retain })
      .catch((error: Error) => this.log.warn(`the keep schedule was not set: ${error.message}`));
    void this.keep().catch((error: Error) => this.log.warn(`keeping the growing tables at boot failed: ${error.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }

  /** One pass over every growing table at now; what each pass made, dropped and deleted. */
  async keep(now = new Date()): Promise<Kept[]> {
    const out: Kept[] = [];
    for (const one of GROWING) {
      let made = 0;
      for (const ahead of [0, 1]) {
        const [row] = await this.db.$queryRaw<{ made: boolean }[]>`
          SELECT ensure_month_partition(${one.table}, ${utc(monthStart(now, ahead))}::timestamp(3)) AS made`;
        made += row.made ? 1 : 0;
      }
      const cutoff = utc(new Date(now.getTime() - this.keepDays[one.table] * MS_PER_DAY));
      const [gone] = await this.db.$queryRaw<{ dropped: number }[]>`
        SELECT drop_months_before(${one.table}, ${cutoff}::timestamp(3)) AS dropped`;
      // Constants of GROWING, never input: the names cannot be bound as parameters.
      const deleted = await this.db.$executeRaw`
        DELETE FROM ${Prisma.raw(`"${one.table}"`)} WHERE ${Prisma.raw(`"${one.column}"`)} < ${cutoff}::timestamp(3)`;
      out.push({ table: one.table, made, dropped: gone.dropped, deleted });
    }
    const changed = out.filter((one) => one.made + one.dropped + one.deleted > 0);
    if (changed.length > 0) {
      this.log.log(changed.map((one) => `${one.table}: ${one.made} made, ${one.dropped} months dropped, ${one.deleted} rows deleted`).join("; "));
    }
    return out;
  }

  /** How each growing table stands at now, for the health page. */
  async state(now = new Date()): Promise<TableKeep[]> {
    const next = partName("", monthStart(now, 1));
    return Promise.all(
      GROWING.map(async (one) => {
        const rows = await this.db.$queryRaw<{ name: string }[]>`
          SELECT c.relname::TEXT AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
           WHERE i.inhparent = to_regclass(format('%I', ${one.table}::TEXT))`;
        const months = rows
          .map((row) => PART.exec(row.name))
          .filter((match): match is RegExpExecArray => match !== null)
          .map((match) => `${match[1]}-${match[2]}`)
          .sort();
        return {
          table: one.table,
          keepDays: this.keepDays[one.table],
          months: months.length,
          oldest: months[0] ?? null,
          nextMonth: rows.some((row) => row.name === `${one.table}${next}`),
        };
      }),
    );
  }
}
