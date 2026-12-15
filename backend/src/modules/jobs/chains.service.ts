import { createHash } from "node:crypto";

import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type Chain, type DatasetRole, type DatasetUseTarget, type Job, type JobStatus, type Release } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { folderOf } from "../datasets/dto/dataset.dto.js";
import type {
  ChainCountsView,
  ChainDataView,
  ChainDetailView,
  ChainJoinView,
  ChainOfferView,
  ChainReleaseView,
  ChainView,
  CreateChainDto,
  GiveValuesDto,
  ListChainsDto,
} from "./dto/chain.dto.js";
import { JobsService, STATUSES } from "./jobs.service.js";

const ACTIVE: JobStatus[] = ["WAITING", "QUEUED", "RUNNING"];
const STOPPED: JobStatus[] = ["FAILED", "CANCELLED"];

interface ChainRow {
  chain: string;
  group: string;
  description: string;
  model?: string;
  params: string[];
  fixed?: string[];
  data?: {
    split: string;
    files: { file: string; clips: number; hours: number }[];
    base?: string;
    split_keys?: string[];
    word?: string;
    rooms?: { test: string[]; learning: string[] };
  };
  steps: { goal: string; run: "makes" | "takes" | null; needs: string[]; ladder?: boolean; deploys?: boolean; release?: boolean; app?: boolean }[];
  chips?: { default: string; names: string[] };
  package?: string;
}

type DeployedRow = { run: string; row?: string; word?: string; package?: string; classes?: number; valImages?: number; map50_95?: number };

interface GoalRow {
  goal: string;
  group: string;
  gpu: boolean;
}

type StepRow = Pick<
  Job,
  "id" | "step" | "goal" | "group" | "gpu" | "status" | "params" | "resumeFrom" | "needs" | "makesRun" | "takesRun" | "makesLadder" | "makesRelease" | "exitCode" | "reason" | "startedAt" | "finishedAt"
>;
type Held = Chain & { createdBy: { id: string; name: string } | null; jobs: StepRow[] };
type Sent = { release: Pick<Release, "id" | "kind" | "chip" | "board" | "version" | "chainId"> };
type Detailed = Held & { releases: Sent[] };

const HELD = {
  createdBy: { select: { id: true, name: true } },
  jobs: {
    orderBy: { step: "asc" },
    select: {
      id: true,
      step: true,
      goal: true,
      group: true,
      gpu: true,
      status: true,
      params: true,
      resumeFrom: true,
      needs: true,
      makesRun: true,
      takesRun: true,
      makesLadder: true,
      makesRelease: true,
      exitCode: true,
      reason: true,
      startedAt: true,
      finishedAt: true,
    },
  },
} as const satisfies Prisma.ChainInclude;

const DETAILED = {
  ...HELD,
  releases: {
    orderBy: [{ createdAt: "asc" }, { releaseId: "asc" }],
    select: { release: { select: { id: true, kind: true, chip: true, board: true, version: true, chainId: true } } },
  },
} as const satisfies Prisma.ChainInclude;

const at = (value: Date | null) => value?.toISOString() ?? null;
const nameOf = (param: string) => param.slice(0, param.indexOf("="));

const JOIN_CODE = 6;

type Flagged = { id: string; folder: string; sha256: string };
type RoomCheck = { roomSeen: boolean; testBoards: string[] };
// A speaker goes to the strictest role datasets give them, as srpipe.core.splits.one_role_each moves them.
const STRICT: DatasetRole[] = ["TEST", "VAL", "TRAIN"];

/** <base>+<code>, as srpipe.core.splits.derived_name names a split joined with web datasets: code the first hex digits
 *  of the sha256 of "base|folder:sha256|..." in folder order (KEHOACH 10.9). */
export function derivedName(base: string, apps: Pick<Flagged, "folder" | "sha256">[]): string {
  const listed = [...apps].sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0)).map((one) => `${one.folder}:${one.sha256}`);
  return `${base}+${createHash("sha256").update([base, ...listed].join("|"), "utf8").digest("hex").slice(0, JOIN_CODE)}`;
}

/** params with every name of given replaced by its given value, kept in order otherwise. */
function merged(params: string[], given: string[]): string[] {
  const names = new Set(given.map(nameOf));
  return [...params.filter((one) => !names.has(nameOf(one))), ...given];
}

function viewOf(chain: Held): ChainView {
  const current = chain.jobs.find((one) => one.status !== "DONE");
  return {
    id: chain.id,
    chain: chain.chain,
    group: chain.group,
    params: chain.params,
    gpu: chain.gpu,
    status: chain.status,
    host: chain.host,
    run: chain.run,
    steps: chain.jobs.length,
    done: chain.jobs.filter((one) => one.status === "DONE").length,
    current: current ? { step: current.step ?? 0, goal: current.goal, status: current.status } : null,
    createdBy: chain.createdBy,
    createdAt: chain.createdAt.toISOString(),
    startedAt: at(chain.startedAt),
    finishedAt: at(chain.finishedAt),
  };
}

function releaseOf(chainId: string, { release }: Sent): ChainReleaseView {
  return { id: release.id, kind: release.kind, chip: release.chip, board: release.board, version: release.version, madeHere: release.chainId === chainId };
}

function detailOf(chain: Detailed): ChainDetailView {
  return {
    ...viewOf(chain),
    retryOfId: chain.retryOfId,
    releases: chain.releases.map((one) => releaseOf(chain.id, one)),
    ladder: Array.isArray(chain.ladder) ? (chain.ladder as unknown as ChainDetailView["ladder"]) : [],
    stepRows: chain.jobs.map((one) => ({
      id: one.id,
      step: one.step ?? 0,
      goal: one.goal,
      gpu: one.gpu,
      status: one.status,
      params: one.params,
      needs: one.needs,
      makesRun: one.makesRun,
      takesRun: one.takesRun,
      makesLadder: one.makesLadder,
      makesRelease: one.makesRelease,
      exitCode: one.exitCode,
      reason: one.reason,
      startedAt: at(one.startedAt),
      finishedAt: at(one.finishedAt),
    })),
  };
}

/** Chains of the catalogue run step by step on one worker (KEHOACH 10.9); the worker moves them, the api starts and steers them. */
@Injectable()
export class ChainsService {
  constructor(
    private readonly db: PrismaService,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
  ) {}

  /** Every chain some live worker offers, with the machines able to run all of it. */
  async catalogue(): Promise<ChainOfferView[]> {
    const byChain = new Map<string, ChainOfferView>();
    for (const worker of await this.jobs.liveWorkers()) {
      const goals = new Map((worker.goals as unknown as GoalRow[]).map((row) => [row.goal, row]));
      const deployed = (worker.models ?? {}) as unknown as Record<string, DeployedRow>;
      for (const row of worker.chains as unknown as ChainRow[]) {
        const steps = row.steps.map((step) => ({
          goal: step.goal,
          gpu: goals.get(step.goal)?.gpu ?? false,
          run: step.run ?? null,
          needs: step.needs ?? [],
          ladder: step.ladder ?? false,
          deploys: step.deploys ?? false,
          release: step.release ?? false,
          app: step.app ?? false,
        }));
        const model = row.model ?? row.chain;
        const held = byChain.get(row.chain) ?? {
          chain: row.chain,
          group: row.group,
          description: row.description,
          model,
          params: [...row.params],
          fixed: row.fixed ?? [],
          data: row.data?.split ? row.data : null,
          chips: row.chips ?? { default: "esp32s3", names: ["esp32s3"] },
          package: row.package ?? "",
          deployed: deployed[model] ?? null,
          joins: null,
          gpu: steps.some((step) => step.gpu),
          steps,
          workers: [],
        };
        if (steps.every((step) => goals.has(step.goal)) && (worker.gpu || !held.gpu)) {
          held.workers.push(worker.name);
        }
        byChain.set(row.chain, held);
      }
    }
    for (const offer of byChain.values()) {
      offer.joins = offer.data && offer.steps.some((step) => step.app) ? await this.joinsOf(offer.data) : null;
    }
    return [...byChain.values()].sort((a, b) => a.chain.localeCompare(b.chain));
  }

  /** The datasets flagged "Dùng để học" for a chain's model and not withdrawn, in folder order (KEHOACH 10.9): wake's
   *  for the word its config holds, the command model's when its data names no word. */
  private async flagged(data: ChainDataView): Promise<Flagged[]> {
    const target = data.word ? { target: "WAKE" as const, wake: { text: { equals: data.word, mode: "insensitive" as const } } } : { target: "COMMAND" as const };
    const uses = await this.db.datasetUse.findMany({
      where: { ...target, dataset: { withdrawnAt: null } },
      select: { dataset: { select: { id: true, name: true, version: true, manifestSha256: true } } },
    });
    const byId = new Map(uses.map(({ dataset }) => [dataset.id, { id: dataset.id, folder: folderOf(dataset.name, dataset.version), sha256: dataset.manifestSha256 }]));
    return [...byId.values()].sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));
  }

  private async joinsOf(data: ChainDataView): Promise<ChainJoinView> {
    const apps = await this.flagged(data);
    const ids = apps.map((one) => one.id);
    const items = apps.length > 0 ? await this.db.datasetItem.count({ where: { datasetId: { in: ids } } }) : 0;
    return { datasets: apps.length, items, ...(await this.roomsOf(data, ids)) };
  }

  /** The room rule of KEHOACH 1.3 over a chain's base split and the datasets ids, as its join will check it: every
   *  speaker in the strictest role they hold, unedited ASR words out of val and test for the command join, and broken
   *  when every board of the test sets also feeds learning. The join also drops clips saying an unseen command, so this
   *  warns and never refuses. */
  private async roomsOf(data: ChainDataView, ids: string[]): Promise<RoomCheck> {
    const items = ids.length
      ? await this.db.datasetItem.findMany({
          where: { datasetId: { in: ids } },
          select: { speaker: true, role: true, source: true, textSource: true, sample: { select: { deviceId: true } } },
        })
      : [];
    const roleOf = new Map<string, DatasetRole>();
    for (const one of items) {
      const held = roleOf.get(one.speaker);
      if (!held || STRICT.indexOf(one.role) < STRICT.indexOf(held)) {
        roleOf.set(one.speaker, one.role);
      }
    }
    const test = new Set(data.rooms?.test ?? []);
    const learning = new Set(data.rooms?.learning ?? []);
    for (const one of items) {
      const role = roleOf.get(one.speaker) ?? one.role;
      const room = one.source === "BOARD" ? one.sample?.deviceId : null;
      if (!room || (!data.word && one.textSource === "ASR" && role !== "TRAIN")) {
        continue;
      }
      (role === "TEST" ? test : learning).add(room);
    }
    const testBoards = [...test].sort();
    return { roomSeen: testBoards.length > 0 && testBoards.every((one) => learning.has(one)), testBoards };
  }

  /** For each "Dùng để học" row of a dataset, the room rule of the join a retrain of that model would make with the
   *  dataset flagged as well; null when no live worker offers a join for that model. */
  async roomsWith(datasetId: string, uses: { target: DatasetUseTarget; wake: string | null }[]): Promise<(RoomCheck | null)[]> {
    const joins = (await this.catalogue()).filter((one) => one.data && one.steps.some((step) => step.app));
    const same = (a: string | undefined, b: string | null) => (a ?? "").toLocaleLowerCase("vi") === (b ?? "").toLocaleLowerCase("vi");
    return Promise.all(
      uses.map(async (use) => {
        const offer = joins.find((one) => (use.target === "WAKE" ? same(one.data?.word, use.wake) : !one.data?.word));
        if (!offer?.data) {
          return null;
        }
        const ids = new Set([...(await this.flagged(offer.data)).map((one) => one.id), datasetId]);
        return this.roomsOf(offer.data, [...ids]);
      }),
    );
  }

  /** APP=, SPLIT_AS= and a SET pointing every split key at the join, or null when the chain has no join, no dataset is
   *  flagged for its model, or SET already names a split key: an engineer's own split (KEHOACH 10.9). */
  private async joinParams(offer: ChainOfferView, params: string[]): Promise<string[] | null> {
    const data = offer.data;
    const keys = data?.split_keys ?? [];
    if (!data?.base || keys.length === 0 || !offer.steps.some((step) => step.app)) {
      return null;
    }
    const set = (params.find((one) => nameOf(one) === "SET") ?? "SET=").slice("SET=".length).split(/\s+/).filter(Boolean);
    if (set.some((one) => keys.includes(nameOf(one)))) {
      return null;
    }
    const apps = await this.flagged(data);
    if (apps.length === 0) {
      return null;
    }
    const joined = derivedName(data.base, apps);
    return [
      `APP=${apps.map((one) => `${one.folder}:${one.sha256}`).join(",")}`,
      `SPLIT_AS=${joined}`,
      `SET=${[...set, ...keys.map((key) => `${key}=${joined}`)].join(" ")}`,
    ];
  }

  async list(query: ListChainsDto): Promise<Page<ChainView>> {
    await this.jobs.sweep();
    const term = query.search?.trim();
    const where: Prisma.ChainWhereInput = {
      AND: [
        query.status ? { status: query.status } : {},
        query.chain ? { chain: query.chain } : {},
        term
          ? { OR: [{ chain: { contains: term, mode: "insensitive" } }, { run: { contains: term, mode: "insensitive" } }, { id: { startsWith: term.toLowerCase() } }] }
          : {},
      ],
    };
    const [rows, found] = await Promise.all([
      this.db.chain.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: query.skip, take: query.take, include: HELD }),
      this.db.chain.count({ where, take: COUNT_CEILING + 1 }),
    ]);
    return { rows: rows.map(viewOf), ...countedTo(found) };
  }

  async counts(): Promise<ChainCountsView> {
    await this.jobs.sweep();
    const [grouped, byName] = await Promise.all([
      this.db.chain.groupBy({ by: ["status"], _count: { _all: true } }),
      this.db.chain.groupBy({ by: ["chain"], _count: { _all: true } }),
    ]);
    const byStatus = Object.fromEntries(STATUSES.map((status) => [status, 0])) as Record<string, number>;
    for (const row of grouped) {
      byStatus[row.status] = row._count._all;
    }
    const byChain = Object.fromEntries(byName.map((row) => [row.chain, row._count._all]));
    return { all: Object.values(byStatus).reduce((sum, one) => sum + one, 0), byStatus, byChain };
  }

  async get(id: string): Promise<ChainDetailView> {
    await this.jobs.sweep();
    return detailOf(await this.found(id));
  }

  /** Queue every step of a chain a live worker offers with its fixed values; a step waits for a needed value still missing. */
  async create(body: CreateChainDto, viewer: Viewer): Promise<ChainDetailView> {
    const offer = (await this.catalogue()).find((one) => one.chain === body.chain);
    if (!offer) {
      throw new ConflictException("CHAIN_UNAVAILABLE");
    }
    const chip = body.chip ?? offer.chips.default;
    if (!offer.chips.names.includes(chip)) {
      throw new ConflictException("CHIP_UNKNOWN");
    }
    const ownChip = chip === offer.chips.default;
    const asked = merged(offer.fixed, [...(body.params ?? []), ...(ownChip ? [] : [`SRPIPE_CHIP=${chip}`])]);
    const join = await this.joinParams(offer, asked);
    const params = join ? merged(asked, join) : asked;
    const given = new Set(params.map(nameOf));
    // A release packs firmware/models/, which only a deploy for the default chip writes (KEHOACH 10.9).
    const steps = offer.steps.filter((step) => (ownChip || !(step.deploys || step.release)) && (join !== null || !step.app));
    const groups = new Map((await this.jobs.goals()).map((goal) => [goal.goal, goal.group]));
    const id = await this.db.$transaction(async (tx) => {
      const chain = await tx.chain.create({ data: { chain: offer.chain, group: offer.group, params, gpu: offer.gpu, createdById: viewer.userId } });
      for (const [step, row] of steps.entries()) {
        const needs = row.needs.filter((name) => !given.has(name));
        await tx.job.create({
          data: {
            goal: row.goal,
            group: groups.get(row.goal) ?? offer.group,
            gpu: row.gpu,
            params,
            chainId: chain.id,
            step,
            makesRun: row.run === "makes",
            takesRun: row.run === "takes",
            makesLadder: row.ladder,
            makesRelease: row.release,
            needs,
            status: needs.length > 0 ? "WAITING" : "QUEUED",
            createdById: viewer.userId,
          },
        });
      }
      await this.jobs.settle(chain.id, tx);
      return chain.id;
    });
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.CHAIN_CREATE, subject: AUDIT_SUBJECTS.CHAIN, subjectId: id, meta: { chain: offer.chain, params } });
    return detailOf(await this.found(id));
  }

  /** The running step is asked to stop as a job is; steps not started end now. */
  async cancel(id: string, viewer: Viewer): Promise<ChainDetailView> {
    const chain = await this.found(id);
    if (!ACTIVE.includes(chain.status)) {
      throw new ConflictException("CHAIN_NOT_RUNNING");
    }
    await this.db.$transaction(async (tx) => {
      await tx.job.updateMany({ where: { chainId: id, status: "RUNNING" }, data: { status: "CANCELLING" } });
      await this.jobs.stop(id, "CANCELLED", tx);
    });
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.CHAIN_CANCEL, subject: AUDIT_SUBJECTS.CHAIN, subjectId: id });
    return detailOf(await this.found(id));
  }

  /** Give the steps not yet run a value they wait for, such as the int8 row ROW= chosen on the board-recorded set. */
  async give(id: string, body: GiveValuesDto, viewer: Viewer): Promise<ChainDetailView> {
    const chain = await this.found(id);
    if (!ACTIVE.includes(chain.status)) {
      throw new ConflictException("CHAIN_NOT_RUNNING");
    }
    const ahead = chain.jobs.filter((one) => one.status === "WAITING" || one.status === "QUEUED");
    const waitedFor = new Set(ahead.flatMap((one) => one.needs));
    if (body.params.some((param) => !waitedFor.has(nameOf(param)))) {
      throw new ConflictException("VALUE_NOT_NEEDED");
    }
    const names = new Set(body.params.map(nameOf));
    await this.db.$transaction(async (tx) => {
      await tx.chain.update({ where: { id }, data: { params: merged(chain.params, body.params) } });
      for (const step of ahead) {
        const needs = step.needs.filter((name) => !names.has(name));
        await tx.job.updateMany({
          where: { id: step.id, status: step.status },
          data: { params: merged(step.params, body.params), needs, status: needs.length > 0 ? "WAITING" : "QUEUED" },
        });
      }
      await this.jobs.settle(id, tx);
    });
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.CHAIN_VALUES, subject: AUDIT_SUBJECTS.CHAIN, subjectId: id, meta: { params: body.params } });
    return detailOf(await this.found(id));
  }

  /** A new chain from the first step not done, on the same machine and with the run already made (KEHOACH 10.9). */
  async retry(id: string, viewer: Viewer): Promise<ChainDetailView> {
    const old = await this.found(id);
    const from = old.jobs.findIndex((one) => one.status !== "DONE");
    if (!STOPPED.includes(old.status) || from < 0) {
      throw new ConflictException("CHAIN_NOT_STOPPED");
    }
    const runMade = old.jobs.slice(0, from).some((one) => one.makesRun);
    const next = await this.db.$transaction(async (tx) => {
      const chain = await tx.chain.create({
        data: {
          chain: old.chain,
          group: old.group,
          params: old.params,
          gpu: old.gpu,
          host: old.host,
          run: runMade ? old.run : null,
          retryOfId: old.id,
          createdById: viewer.userId,
        },
      });
      for (const [step, row] of old.jobs.slice(from).entries()) {
        await tx.job.create({
          data: {
            goal: row.goal,
            group: row.group,
            gpu: row.gpu,
            params: row.params,
            resumeFrom: row.resumeFrom,
            chainId: chain.id,
            step,
            makesRun: row.makesRun,
            takesRun: row.takesRun,
            makesLadder: row.makesLadder,
            makesRelease: row.makesRelease,
            needs: row.needs,
            status: row.needs.length > 0 ? "WAITING" : "QUEUED",
            createdById: viewer.userId,
          },
        });
      }
      await this.jobs.settle(chain.id, tx);
      return chain.id;
    });
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.CHAIN_RETRY, subject: AUDIT_SUBJECTS.CHAIN, subjectId: next, meta: { retryOf: id, from: old.jobs[from]?.goal } });
    return detailOf(await this.found(next));
  }

  private async found(id: string): Promise<Detailed> {
    const chain = await this.db.chain.findUnique({ where: { id }, include: DETAILED });
    if (!chain) {
      throw new NotFoundException("CHAIN_NOT_FOUND");
    }
    return chain;
  }
}
