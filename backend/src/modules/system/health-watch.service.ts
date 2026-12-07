import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { itemKey, NoticeItemsService } from "../notifications/notice-items.service.js";
import { SystemService } from "./system.service.js";

const MS_PER_S = 1000;
const PERCENT = 100;
const WORKER_PREFIX = "worker-";

/** The ADMIN's bell over the Sức khoẻ page (KEHOACH 10.11): each probe that turns bad opens one SYSTEM_ALERT, and clears it
 *  when it turns good. A timer of the process, not a BullMQ job, so a Redis that is down is told too. */
@Injectable()
export class HealthWatch implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(HealthWatch.name);
  private readonly everyMs: number;
  private readonly diskFreeMinPct: number;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: PrismaService,
    private readonly system: SystemService,
    private readonly items: NoticeItemsService,
    config: ConfigService<Env, true>,
  ) {
    this.everyMs = config.get("HEALTH_WATCH_SECONDS", { infer: true }) * MS_PER_S;
    this.diskFreeMinPct = config.get("DISK_FREE_MIN_PCT", { infer: true });
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.watch().catch((error: Error) => this.log.warn(`health watch failed: ${error.message}`)), this.everyMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** One look at every probe; a probe that could not be read opens and clears nothing. */
  async watch(now = new Date()): Promise<void> {
    const checks = await this.system.checks(now);
    // Postgres down leaves nothing to write the alert into; OFF is a service this api is not set up to use.
    for (const service of checks.services.filter((one) => one.name !== "postgres" && one.state !== "OFF")) {
      await this.judge(`service-${service.name}`, service.state === "DOWN", { check: "SERVICE_DOWN", name: service.name });
    }
    if (checks.workers) {
      for (const worker of checks.workers) {
        await this.judge(`${WORKER_PREFIX}${worker.name}`, !worker.live, { check: "WORKER_LOST", name: worker.name, since: worker.beatAt });
      }
      await this.forgetWorkers(checks.workers.map((one) => one.name));
    }
    if (checks.queue && checks.workers) {
      const live = checks.workers.filter((one) => one.live);
      const stuck = (checks.queue.queued > 0 && live.length === 0) || (checks.queue.queuedGpu > 0 && !live.some((one) => one.gpu));
      await this.judge("queue-stuck", stuck, { check: "QUEUE_STUCK", count: checks.queue.queued });
    }
    const { diskTotalBytes: total, diskFreeBytes: free } = checks.disk;
    if (total && free !== null) {
      const freePct = Math.round((free / total) * PERCENT);
      await this.judge("disk", freePct < this.diskFreeMinPct, { check: "DISK_LOW", freePct });
    }
    if (checks.tables) {
      const missing = checks.tables.filter((one) => !one.nextMonth).map((one) => one.table);
      await this.judge("partitions", missing.length > 0, { check: "PARTITION_MISSING", name: missing.join(","), count: missing.length });
    }
  }

  private async judge(id: string, bad: boolean, facts: Record<string, unknown>): Promise<void> {
    if (bad) {
      await this.items.open("SYSTEM_ALERT", { type: "SYSTEM", id }, { facts });
    } else {
      await this.items.clear(itemKey("SYSTEM_ALERT", id));
    }
  }

  // A machine taken off the Worker table says nothing more, so its alert would wait forever.
  private async forgetWorkers(known: string[]): Promise<void> {
    const prefix = itemKey("SYSTEM_ALERT", WORKER_PREFIX);
    const held = await this.db.noticeItem.findMany({ where: { kind: "SYSTEM_ALERT", key: { startsWith: prefix } }, select: { key: true } });
    for (const one of held) {
      const name = one.key.slice(prefix.length);
      if (!name.includes(":") && !known.includes(name)) {
        await this.items.clear(one.key);
      }
    }
  }
}
