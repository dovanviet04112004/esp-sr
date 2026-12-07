import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import type { JobStatus } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Env } from "../../config/env.schema.js";
import { PartitionsService } from "../../database/partitions.service.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { DevicesService } from "../devices/devices.service.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import type { JobQueueView, ServiceHealthView, ServiceName, StorageView, SystemHealthView, WorkerHealthView } from "./dto/system.dto.js";

// A dependency that is down holds a call (Redis queues it, Postgres waits for a connection), so every read has a deadline.
export const PROBE_TIMEOUT_MS = 2000;
const MS_PER_S = 1000;
const OPEN: JobStatus[] = ["WAITING", "QUEUED", "RUNNING", "CANCELLING"];
const LIVE: JobStatus[] = ["RUNNING", "CANCELLING"];
const MINIO_LIVE = "/minio/health/live";
const MINIO_CAPACITY = "/minio/metrics/v3/cluster/health";
const MINIO_OBJECTS = "/minio/metrics/v3/cluster/usage/objects";
// MinIO opens its metrics to a JWT signed with the key's secret, as `mc admin prometheus generate` makes it.
const METRICS_ISSUER = "prometheus";
const METRICS_TOKEN_S = 60;
const SAMPLE = /^([a-z_]+)\s+(\S+)$/;

type Disk = Omit<StorageView, "databaseBytes" | "diskFreeMinPct" | "tables">;

export interface HealthChecks {
  services: ServiceHealthView[];
  workers: WorkerHealthView[] | null;
  queue: JobQueueView | null;
  disk: Disk;
  tables: StorageView["tables"];
}

/** The answer, or null when it failed or did not come within PROBE_TIMEOUT_MS. */
async function within<T>(work: PromiseLike<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([Promise.resolve(work), late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The unlabelled samples of a Prometheus text answer, by metric name. */
function samplesOf(text: string): Map<string, number> {
  const found = new Map<string, number>();
  for (const line of text.split("\n")) {
    const [, name, raw] = SAMPLE.exec(line.trim()) ?? [];
    const value = Number(raw);
    if (name && Number.isFinite(value)) {
      found.set(name, Math.round(value));
    }
  }
  return found;
}

async function bodyIfOk(res: Response): Promise<string | null> {
  const body = await res.text();
  return res.ok ? body : null;
}

/** What the Sức khoẻ page shows (KEHOACH 10.12): reads only, and a dependency that is down nulls its part, never the answer. */
@Injectable()
export class SystemService {
  constructor(
    private readonly db: PrismaService,
    private readonly redis: RedisService,
    private readonly mqtt: MqttService,
    private readonly devices: DevicesService,
    private readonly partitions: PartitionsService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async health(viewer: Viewer): Promise<SystemHealthView> {
    const checkedAt = new Date();
    const [checks, boards, databaseBytes] = await Promise.all([this.checks(checkedAt), within(this.devices.counts(viewer)), within(this.databaseBytes())]);
    return {
      checkedAt: checkedAt.toISOString(),
      services: checks.services,
      refused: this.mqtt.refusedAll(),
      workers: checks.workers,
      workerLostS: this.config.get("WORKER_LOST_SECONDS", { infer: true }),
      queue: checks.queue,
      storage: { databaseBytes, ...checks.disk, diskFreeMinPct: this.config.get("DISK_FREE_MIN_PCT", { infer: true }), tables: checks.tables },
      boards,
    };
  }

  /** The probes a card of the page turns bad on, which the health watch reads too, so the bell and the page agree
   *  (KEHOACH 10.11). */
  async checks(at: Date): Promise<HealthChecks> {
    const lostBefore = new Date(at.getTime() - this.config.get("WORKER_LOST_SECONDS", { infer: true }) * MS_PER_S);
    const [services, workers, queue, disk, tables] = await Promise.all([
      this.services(),
      within(this.workers(lostBefore)),
      within(this.queue(lostBefore)),
      this.disk(),
      within(this.partitions.state(at)),
    ]);
    return { services, workers, queue, disk, tables };
  }

  private services(): Promise<ServiceHealthView[]> {
    const minio = this.config.get("MINIO_URL", { infer: true });
    return Promise.all([
      this.probe("postgres", () => this.db.$queryRaw`SELECT 1`),
      this.probe("redis", () => this.redis.quick((client) => client.ping())),
      this.probe("minio", minio ? () => fetch(new URL(MINIO_LIVE, minio), { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }).then(bodyIfOk) : null),
      this.link(),
    ]);
  }

  /** UP with how long the answer took, DOWN without one, OFF when the api is not set up to use it. */
  private async probe(name: ServiceName, ask: (() => PromiseLike<unknown>) | null): Promise<ServiceHealthView> {
    if (!ask) {
      return { name, state: "OFF", latencyMs: null };
    }
    const started = performance.now();
    const answer = await within(ask());
    if (answer === null) {
      return { name, state: "DOWN", latencyMs: null };
    }
    return { name, state: "UP", latencyMs: Number((performance.now() - started).toFixed(1)) };
  }

  private async link(): Promise<ServiceHealthView> {
    const state = !this.config.get("MQTT_URL", { infer: true }) ? "OFF" : this.mqtt.connected ? "UP" : "DOWN";
    return { name: "mqtt", state, latencyMs: null };
  }

  private async workers(lostBefore: Date): Promise<WorkerHealthView[]> {
    const rows = await this.db.worker.findMany({
      select: { name: true, gpu: true, commit: true, beatAt: true },
      orderBy: [{ beatAt: "desc" }, { name: "asc" }],
    });
    return rows.map((row) => ({ ...row, live: row.beatAt >= lostBefore, beatAt: row.beatAt.toISOString() }));
  }

  /** The open jobs by status; a job whose machine went silent counts as the sweep of GET /jobs will leave it, failed. */
  private async queue(lostBefore: Date): Promise<JobQueueView> {
    const [grouped, silent] = await Promise.all([
      this.db.job.groupBy({ by: ["status", "gpu"], where: { status: { in: OPEN } }, _count: { _all: true } }),
      this.db.job.count({ where: { status: { in: LIVE }, beatAt: { lt: lostBefore } } }),
    ]);
    const count = (statuses: JobStatus[], gpuOnly = false) =>
      grouped
        .filter((row) => statuses.includes(row.status) && (!gpuOnly || row.gpu))
        .reduce((sum, row) => sum + row._count._all, 0);
    // Two statements: a sweep landing between them must not show a negative count.
    const running = Math.max(0, count(LIVE) - silent);
    return { waiting: count(["WAITING"]), queued: count(["QUEUED"]), queuedGpu: count(["QUEUED"], true), running };
  }

  private async databaseBytes(): Promise<number> {
    const [row] = await this.db.$queryRaw<{ bytes: bigint }[]>`SELECT pg_database_size(current_database()) AS bytes`;
    return Number(row.bytes);
  }

  private async disk(): Promise<Disk> {
    const [capacity, objects] = await Promise.all([this.metrics(MINIO_CAPACITY), this.metrics(MINIO_OBJECTS)]);
    return {
      diskTotalBytes: capacity?.get("minio_cluster_health_capacity_usable_total_bytes") ?? null,
      diskFreeBytes: capacity?.get("minio_cluster_health_capacity_usable_free_bytes") ?? null,
      objectsBytes: objects?.get("minio_cluster_usage_objects_total_bytes") ?? null,
      objectsCount: objects?.get("minio_cluster_usage_objects_count") ?? null,
    };
  }

  private async metrics(path: string): Promise<Map<string, number> | null> {
    const url = this.config.get("MINIO_URL", { infer: true });
    const accessKey = this.config.get("MINIO_ACCESS_KEY", { infer: true });
    const secretKey = this.config.get("MINIO_SECRET_KEY", { infer: true });
    if (!url || !accessKey || !secretKey) {
      return null;
    }
    const token = this.jwt.sign({ sub: accessKey, iss: METRICS_ISSUER }, { secret: secretKey, algorithm: "HS512", expiresIn: METRICS_TOKEN_S });
    const asked = fetch(new URL(path, url), { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    const text = await within(asked.then(bodyIfOk));
    return text === null ? null : samplesOf(text);
  }
}
