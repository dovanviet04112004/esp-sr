import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma, type Job, type JobStatus } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import type { CreateJobDto, GoalView, JobCountsView, JobLogView, JobMetricsView, JobView, ListJobsDto, WorkerView } from "./dto/job.dto.js";

// The bucket deploy/minio/init.sh makes for logs, and the key srworker.storage.log_key writes each chunk under.
const LOG_BUCKET = "logs";
const CHUNKS_PER_READ = 8;
const MS_PER_S = 1000;
const LIVE: JobStatus[] = ["RUNNING", "CANCELLING"];
export const STATUSES: JobStatus[] = ["WAITING", "QUEUED", "RUNNING", "CANCELLING", "DONE", "FAILED", "CANCELLED"];

function logKey(jobId: string, chunk: number): string {
  return `jobs/${jobId}/log-${String(chunk).padStart(6, "0")}.txt`;
}

interface CatalogueRow {
  goal: string;
  group: string;
  description: string;
  gpu: boolean;
  params: string[];
  dataset?: boolean;
  import?: boolean;
}

/** Where a job is asked from: the Nâng cao tab, a dataset's page, or the import page (KEHOACH 10.9). */
export type JobAsker = "page" | "dataset" | "import";

type Held = Job & {
  createdBy: { id: string; name: string } | null;
  chain: { id: string; chain: string; _count: { jobs: number } } | null;
};

const HELD = {
  createdBy: { select: { id: true, name: true } },
  chain: { select: { id: true, chain: true, _count: { select: { jobs: true } } } },
} as const;

function viewOf(job: Held): JobView {
  const at = (value: Date | null) => value?.toISOString() ?? null;
  return {
    id: job.id,
    goal: job.goal,
    group: job.group,
    params: job.params,
    gpu: job.gpu,
    status: job.status,
    progress: job.progress,
    host: job.host,
    commit: job.commit,
    exitCode: job.exitCode,
    reason: job.reason,
    logChunks: job.logChunks,
    newRuns: job.newRuns,
    createdBy: job.createdBy,
    chain: job.chain && job.step !== null ? { id: job.chain.id, chain: job.chain.chain, step: job.step, steps: job.chain._count.jobs } : null,
    createdAt: job.createdAt.toISOString(),
    startedAt: at(job.startedAt),
    finishedAt: at(job.finishedAt),
    beatAt: at(job.beatAt),
  };
}

/** Jobs of the repo's make goals for the workers (KEHOACH 10.9): created and cancelled here, run and reported by a worker. */
@Injectable()
export class JobsService {
  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
  ) {}

  /** Every goal some live worker can run, with the machines that can. */
  async goals(): Promise<GoalView[]> {
    const byGoal = new Map<string, GoalView>();
    for (const worker of await this.liveWorkers()) {
      for (const row of worker.goals as unknown as CatalogueRow[]) {
        const held = byGoal.get(row.goal) ?? {
          ...row,
          params: [...row.params],
          dataset: row.dataset ?? false,
          import: row.import ?? false,
          workers: [],
        };
        held.workers.push(worker.name);
        byGoal.set(row.goal, held);
      }
    }
    return [...byGoal.values()].sort((a, b) => a.group.localeCompare(b.group) || a.goal.localeCompare(b.goal));
  }

  async workers(): Promise<WorkerView[]> {
    const since = this.lostBefore();
    const rows = await this.db.worker.findMany({ orderBy: [{ beatAt: "desc" }] });
    return rows.map((row) => ({
      name: row.name,
      gpu: row.gpu,
      commit: row.commit,
      goals: Array.isArray(row.goals) ? row.goals.length : 0,
      live: row.beatAt >= since,
      beatAt: row.beatAt.toISOString(),
    }));
  }

  async list(query: ListJobsDto): Promise<Page<JobView>> {
    await this.sweep();
    const term = query.search?.trim();
    const where: Prisma.JobWhereInput = {
      AND: [
        query.status ? { status: query.status } : {},
        query.group ? { group: query.group } : {},
        term ? { OR: [{ goal: { contains: term, mode: "insensitive" } }, { id: { startsWith: term.toLowerCase() } }] } : {},
      ],
    };
    const [rows, found] = await Promise.all([
      this.db.job.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: query.skip, take: query.take, include: HELD }),
      this.db.job.count({ where, take: COUNT_CEILING + 1 }),
    ]);
    return { rows: rows.map(viewOf), ...countedTo(found) };
  }

  async counts(): Promise<JobCountsView> {
    await this.sweep();
    const grouped = await this.db.job.groupBy({ by: ["status"], _count: { _all: true } });
    const byStatus = Object.fromEntries(STATUSES.map((status) => [status, 0])) as Record<string, number>;
    for (const row of grouped) {
      byStatus[row.status] = row._count._all;
    }
    return { all: Object.values(byStatus).reduce((sum, one) => sum + one, 0), byStatus };
  }

  async get(id: string): Promise<JobView> {
    await this.sweep();
    return viewOf(await this.found(id));
  }

  /** Queue a goal a live worker can run; a GPU goal waits for a machine with one. A goal that copies a dataset is
   *  queued only by the datasets module, and one that screens an import only by the imports module, each checking its
   *  record first (KEHOACH 10.9). */
  async create(body: CreateJobDto, viewer: Viewer, asker: JobAsker = "page", resumeFrom: string | null = null): Promise<JobView> {
    const goal = (await this.goals()).find((one) => one.goal === body.goal);
    if (!goal) {
      throw new ConflictException("GOAL_UNAVAILABLE");
    }
    const owner: JobAsker = goal.dataset ? "dataset" : goal.import ? "import" : "page";
    if (owner !== asker) {
      throw new ConflictException(owner === "dataset" ? "GOAL_NEEDS_DATASET" : owner === "import" ? "GOAL_NEEDS_IMPORT" : "GOAL_UNAVAILABLE");
    }
    const job = await this.db.job.create({
      data: { goal: goal.goal, group: goal.group, gpu: goal.gpu, params: body.params ?? [], resumeFrom, createdById: viewer.userId },
      include: HELD,
    });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.JOB_CREATE,
      subject: AUDIT_SUBJECTS.JOB,
      subjectId: job.id,
      meta: { goal: job.goal, params: job.params },
    });
    return viewOf(job);
  }

  /** The same goal and parameters as a new job; one stopped part way goes on from the run it saved (KEHOACH 10.9). */
  async retry(id: string, viewer: Viewer): Promise<JobView> {
    const old = await this.found(id);
    if (old.chainId || !["DONE", "FAILED", "CANCELLED"].includes(old.status)) {
      throw new ConflictException(old.chainId ? "JOB_OF_CHAIN" : "JOB_NOT_ENDED");
    }
    return this.create({ goal: old.goal, params: old.params }, viewer, "page", old.resumeFrom);
  }

  /** A queued job ends at once; a running one is asked to stop, and its worker interrupts the make group (KEHOACH 4.4.2).
   *  A chain's step takes the steps after it along, as any stopped step does (KEHOACH 10.9).
   */
  async cancel(id: string, viewer: Viewer): Promise<JobView> {
    const job = await this.found(id);
    if (job.status !== "QUEUED" && job.status !== "WAITING" && job.status !== "RUNNING") {
      throw new ConflictException("JOB_NOT_RUNNING");
    }
    const running = job.status === "RUNNING";
    const moved = await this.db.job.updateMany({
      where: { id, status: job.status },
      data: running ? { status: "CANCELLING" } : { status: "CANCELLED", reason: "CANCELLED", finishedAt: new Date() },
    });
    if (moved.count === 0) {
      throw new ConflictException("JOB_NOT_RUNNING");
    }
    if (job.chainId) {
      await (running ? this.settle(job.chainId) : this.stop(job.chainId, "CHAIN_STOPPED"));
    }
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.JOB_CANCEL, subject: AUDIT_SUBJECTS.JOB, subjectId: id });
    return viewOf(await this.found(id));
  }

  /** The log from chunk `from` on, a few chunks at a time; next says where to read again. */
  async log(id: string, from: number): Promise<JobLogView> {
    const job = await this.found(id);
    const until = Math.min(job.logChunks, from + CHUNKS_PER_READ);
    const parts: string[] = [];
    for (let chunk = from; chunk < until; chunk += 1) {
      parts.push((await this.minio.text(LOG_BUCKET, logKey(id, chunk))) ?? "");
    }
    return { text: parts.join(""), next: Math.max(from, until), more: until < job.logChunks };
  }

  /** The measures the job's METRIC lines reported, as the worker keeps them in jobs/<id>/metrics.json (KEHOACH 10.9). */
  async metrics(id: string): Promise<JobMetricsView> {
    await this.found(id);
    const text = await this.minio.text(LOG_BUCKET, `jobs/${id}/metrics.json`);
    if (text === null) {
      return { rows: [] };
    }
    try {
      const rows = JSON.parse(text) as unknown;
      return { rows: Array.isArray(rows) ? (rows as Record<string, number>[]) : [] };
    } catch {
      return { rows: [] };
    }
  }

  private async found(id: string): Promise<Held> {
    const job = await this.db.job.findUnique({ where: { id }, include: HELD });
    if (!job) {
      throw new NotFoundException("JOB_NOT_FOUND");
    }
    return job;
  }

  private lostBefore(): Date {
    return new Date(Date.now() - this.config.get("WORKER_LOST_SECONDS", { infer: true }) * MS_PER_S);
  }

  /** Workers that reported within WORKER_LOST_SECONDS, with the catalogue of their commit. */
  liveWorkers() {
    return this.db.worker.findMany({ where: { beatAt: { gte: this.lostBefore() } } });
  }

  /** Fail jobs whose worker stopped beating, which would show RUNNING for ever, and stop their chains. */
  async sweep(): Promise<void> {
    const lost = await this.db.job.findMany({ where: { status: { in: LIVE }, beatAt: { lt: this.lostBefore() } }, select: { id: true, chainId: true } });
    if (lost.length === 0) {
      return;
    }
    await this.db.job.updateMany({
      where: { id: { in: lost.map((one) => one.id) }, status: { in: LIVE } },
      data: { status: "FAILED", reason: "WORKER_LOST", finishedAt: new Date() },
    });
    for (const chainId of new Set(lost.flatMap((one) => (one.chainId ? [one.chainId] : [])))) {
      await this.stop(chainId, "CHAIN_STOPPED");
    }
  }

  /** The chain's state from its steps, by the one definition the worker uses too (migration 20261204160000_chains). */
  async settle(chainId: string, db: Prisma.TransactionClient = this.db): Promise<void> {
    await db.$executeRaw`SELECT settle_chain(${chainId})`;
  }

  /** Steps not yet started end with the reason, and the chain settles. */
  async stop(chainId: string, why: string, db: Prisma.TransactionClient = this.db): Promise<void> {
    await db.$executeRaw`SELECT stop_chain(${chainId}, ${why})`;
  }
}
