import { createHash } from "node:crypto";

import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import {
  Prisma,
  type ConsentPurpose,
  type DatasetRole,
  type DatasetUseTarget,
  type Job,
  type PhraseKind,
  type SampleSource,
  type TextSource,
} from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import type { TranscriptPayload } from "../../common/generated/transcript.js";
import { dayWindow } from "../../common/local-day.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { ChainsService } from "../jobs/chains.service.js";
import { JobsService } from "../jobs/jobs.service.js";
import { saidText } from "../recording/slots.js";
import { RegistryService, SAMPLE_BUCKET, VOICE_ERASED, type VoiceErased } from "../speakers/registry.service.js";
import type {
  DatasetBuildView,
  DatasetCountsView,
  DatasetItemView,
  DatasetPreviewView,
  DatasetRowView,
  DatasetRuleDto,
  DatasetRuleView,
  DatasetSpeakerView,
  DatasetUseView,
  DatasetView,
  LeftOutView,
  ListDatasetItemsDto,
  ListDatasetsDto,
  RoleCountView,
  SetDatasetUsesDto,
} from "./dto/dataset.dto.js";
import { folderOf } from "./dto/dataset.dto.js";

/** The bucket deploy/minio/init.sh makes for manifests, read by srworker.materialize under <folder>/manifest.json. */
export const MANIFEST_BUCKET = "datasets";
// The catalogue goal marked "dataset" that copies a dataset and cuts its split (KEHOACH 10.9).
const BUILD_GOAL = "app-split";
const MANIFEST_FORMAT = 1;
const MS_PER_S = 1000;
const ROLES: DatasetRole[] = ["TRAIN", "VAL", "TEST"];
const NEEDS: Record<DatasetRole, ConsentPurpose> = { TRAIN: "TRAINING", VAL: "TRAINING", TEST: "EVALUATION" };
const BUILD_PARAM = "DATASET=";

type Word = { startMs: number; endMs: number; word: string };
type Rule = { kinds: PhraseKind[]; phraseIds: string[]; speakerIds: string[]; sources: SampleSource[]; from: string | null; to: string | null };

interface Candidate {
  id: string;
  speakerId: string;
  code: string;
  source: SampleSource;
  objectKey: string;
  sha256: string;
  sizeBytes: number;
  durationMs: number;
  transcript: Prisma.JsonValue | null;
  phraseText: string | null;
  kind: PhraseKind | null;
  /** The wake word the sample belongs to: its phrase for WAKE, the phrase's wake for WAKE_NEAR. */
  wakeId: string | null;
  wakeText: string | null;
  room: string | null;
}

interface Chosen {
  sampleId: string;
  file: string;
  bucket: string;
  objectKey: string;
  sha256: string;
  bytes: number;
  speaker: string;
  source: SampleSource;
  role: DatasetRole;
  textSource: TextSource;
  text: string;
  words: Word[];
  durationMs: number;
  kind: PhraseKind | null;
  wakeId: string | null;
  wake: string | null;
  room: string | null;
}

interface Placement {
  speakerId: string;
  code: string;
  role: DatasetRole | null;
  kept: boolean;
  reason: string | null;
}

interface Frozen {
  name: string;
  version: number;
  valShare: number;
  testShare: number;
  rule: Rule;
  items: Chosen[];
  placements: Placement[];
  leftOut: Map<string, number>;
}

type RoleCounts = Record<DatasetRole, { items: number; speakers: number; ms: number }>;

// A board stays where it was put, so it stands for the room of the split rules (KEHOACH 1.3, 10.9).
function roomsOf(items: Chosen[]): { testBoards: string[]; roomSeen: boolean } {
  const rooms = (roles: DatasetRole[]) => new Set(items.flatMap((one) => (one.room && roles.includes(one.role) ? [one.room] : [])));
  const test = rooms(["TEST"]);
  const learning = rooms(["TRAIN", "VAL"]);
  return { testBoards: [...test].sort(), roomSeen: test.size > 0 && [...test].every((one) => learning.has(one)) };
}


function flat(text: string): string {
  return text.split(/\s+/).filter((one) => one !== "").join(" ");
}

/** The words of a recording, its text and where they came from; null when it has no label (KEHOACH 10.8). */
function labelOf(one: Candidate): { textSource: TextSource; text: string; words: Word[] } | null {
  const held = one.transcript as TranscriptPayload | null;
  const timed = (words: TranscriptPayload["words"]) => words.map(({ startMs, endMs, word }) => ({ startMs, endMs, word: flat(word) }));
  if (held?.source === "PERSON") {
    return { textSource: "PERSON", text: flat(held.text), words: timed(held.words) };
  }
  if (one.phraseText) {
    // Whisper's times belong to Whisper's words, so only a transcript aligned to the phrase keeps its times.
    return { textSource: "PHRASE", text: flat(one.phraseText), words: held?.source === "PHRASE" ? timed(held.words) : [] };
  }
  return null;
}

/** Each speaker's role (KEHOACH 10.9): kept from the version before when their consent still allows it, else the first
 *  open role of TEST, VAL, TRAIN their consent allows, in the order of sha256(<name>:<code>). The codes of one person, one
 *  added back after leaving a board linked to who they were, share a role, so one voice never sits on two sides (KEHOACH 10.18). */
function place(
  name: string,
  speakers: { id: string; code: string; root: string }[],
  purposes: Map<string, Set<ConsentPurpose>>,
  earlier: Map<string, DatasetRole>,
  shares: { val: number; test: number },
): Placement[] {
  const allows = (id: string, role: DatasetRole) => purposes.get(id)?.has(NEEDS[role]) ?? false;
  const quota: Record<DatasetRole, number> = {
    TRAIN: Infinity,
    VAL: Math.round(shares.val * speakers.length),
    TEST: Math.round(shares.test * speakers.length),
  };
  const taken: Record<DatasetRole, number> = { TRAIN: 0, VAL: 0, TEST: 0 };
  const out: Placement[] = [];
  const put = (members: { id: string; code: string }[], role: DatasetRole | null, kept: boolean) => {
    for (const one of members) {
      const allowed = role !== null && allows(one.id, role);
      if (allowed) {
        taken[role] += 1;
      }
      out.push({ speakerId: one.id, code: one.code, role: allowed ? role : null, kept, reason: allowed ? null : kept ? "ROLE_NOT_ALLOWED" : "NO_CONSENT" });
    }
  };
  const people = new Map<string, { id: string; code: string }[]>();
  for (const one of [...speakers].sort((a, b) => a.code.localeCompare(b.code))) {
    people.set(one.root, [...(people.get(one.root) ?? []), one]);
  }
  const fresh: { id: string; code: string }[][] = [];
  for (const members of people.values()) {
    const before = members.map((one) => earlier.get(one.code)).find((role) => role !== undefined);
    if (before) {
      put(members, before, true);
    } else {
      fresh.push(members);
    }
  }
  const order = (code: string) => createHash("sha256").update(`${name}:${code}`).digest("hex");
  fresh.sort((a, b) => order(a[0].code).localeCompare(order(b[0].code)));
  for (const members of fresh) {
    const fits = (role: DatasetRole) => members.some((one) => allows(one.id, role));
    const open = (["TEST", "VAL", "TRAIN"] as DatasetRole[]).find((role) => fits(role) && taken[role] < quota[role]);
    put(members, open ?? (fits("TRAIN") ? "TRAIN" : fits("TEST") ? "TEST" : null), false);
  }
  return out.sort((a, b) => a.code.localeCompare(b.code));
}

function countRoles(items: { role: DatasetRole; speaker: string; durationMs: number }[]): RoleCounts {
  const counts = Object.fromEntries(ROLES.map((role) => [role, { items: 0, speakers: 0, ms: 0 }])) as RoleCounts;
  const seen = new Set<string>();
  for (const one of items) {
    counts[one.role].items += 1;
    counts[one.role].ms += one.durationMs;
    if (!seen.has(one.speaker)) {
      seen.add(one.speaker);
      counts[one.role].speakers += 1;
    }
  }
  return counts;
}

function roleViews(counts: RoleCounts): RoleCountView[] {
  return ROLES.map((role) => ({ role, items: counts[role].items, speakers: counts[role].speakers, seconds: counts[role].ms / MS_PER_S }));
}

function buildView(job: Job): DatasetBuildView {
  return {
    jobId: job.id,
    status: job.status,
    host: job.host,
    reason: job.reason,
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
  };
}

/** Datasets frozen from accepted samples in one press, their manifests, and the jobs that copy them to a worker
 *  (KEHOACH 10.9). */
@Injectable()
export class DatasetsService {
  private readonly zone: string;
  private readonly shares: { val: number; test: number };

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly registry: RegistryService,
    private readonly jobs: JobsService,
    private readonly chains: ChainsService,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.zone = config.get("APP_TIMEZONE", { infer: true });
    this.shares = { val: config.get("DATASET_VAL_SHARE", { infer: true }), test: config.get("DATASET_TEST_SHARE", { infer: true }) };
  }

  /** What freezing body now would give, written nowhere. */
  async preview(body: DatasetRuleDto): Promise<DatasetPreviewView> {
    const frozen = await this.choose(body);
    return {
      name: frozen.name,
      version: frozen.version,
      folder: folderOf(frozen.name, frozen.version),
      valShare: frozen.valShare,
      testShare: frozen.testShare,
      roles: roleViews(countRoles(frozen.items)),
      speakers: this.speakerViews(frozen.placements, frozen.items),
      leftOut: [...frozen.leftOut].map(([reason, items]) => ({ reason, items })) satisfies LeftOutView[],
      ...roomsOf(frozen.items),
    };
  }

  /** Freeze body into the next version of its name: the manifest in MinIO first, then the rows; never edited after. */
  async freeze(body: DatasetRuleDto, viewer: Viewer): Promise<DatasetView> {
    const frozen = await this.choose(body);
    if (frozen.items.length === 0) {
      throw new ConflictException("DATASET_EMPTY");
    }
    if (roomsOf(frozen.items).roomSeen) {
      throw new ConflictException("DATASET_ROOM_SEEN");
    }
    const folder = folderOf(frozen.name, frozen.version);
    const manifest = `${JSON.stringify(
      {
        format: MANIFEST_FORMAT,
        dataset: folder,
        name: frozen.name,
        version: frozen.version,
        frozenAt: new Date().toISOString(),
        split: { order: "sha256(<name>:<speaker>)", valShare: frozen.valShare, testShare: frozen.testShare, allowAsr: false },
        items: frozen.items.map((one) => ({
          file: one.file,
          bucket: one.bucket,
          key: one.objectKey,
          sha256: one.sha256,
          bytes: one.bytes,
          speaker: one.speaker,
          source: one.source,
          role: one.role,
          textSource: one.textSource,
          text: one.text,
          words: one.words,
          durationMs: one.durationMs,
          kind: one.kind,
          wake: one.wake,
          room: one.room,
        })),
      },
      null,
      1,
    )}\n`;
    const bytes = Buffer.from(manifest, "utf8");
    const manifestKey = `${folder}/manifest.json`;
    await this.minio.store(MANIFEST_BUCKET, manifestKey, bytes);
    const roles = countRoles(frozen.items);
    let id: string;
    try {
      id = await this.db.$transaction(async (tx) => {
        const made = await tx.dataset.create({
          data: {
            name: frozen.name,
            version: frozen.version,
            note: body.note ?? null,
            rule: frozen.rule,
            valShare: frozen.valShare,
            testShare: frozen.testShare,
            manifestKey,
            manifestSha256: createHash("sha256").update(bytes).digest("hex"),
            manifestBytes: bytes.length,
            roles,
            createdById: viewer.userId,
          },
        });
        await tx.datasetItem.createMany({
          data: frozen.items.map(({ wake: _, room: __, ...one }) => ({ datasetId: made.id, ...one, words: one.words as unknown as Prisma.InputJsonValue })),
        });
        return made.id;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("DATASET_VERSION_TAKEN");
      }
      throw error;
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DATASET_FREEZE,
      subject: AUDIT_SUBJECTS.DATASET,
      subjectId: id,
      meta: { folder, items: frozen.items.length, roles },
    });
    return this.get(id);
  }

  async list(query: ListDatasetsDto): Promise<Page<DatasetRowView>> {
    const where = await this.where(query);
    const [rows, total] = await Promise.all([
      this.db.dataset.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: query.skip,
        take: query.take,
        include: { createdBy: { select: { id: true, name: true } } },
      }),
      this.db.dataset.count({ where }),
    ]);
    const builds = await this.buildsOf(rows.map((one) => folderOf(one.name, one.version)));
    return { rows: rows.map((one) => this.rowView(one, builds.get(folderOf(one.name, one.version))?.[0] ?? null)), total };
  }

  async counts(): Promise<DatasetCountsView> {
    const [all, withdrawn] = await Promise.all([this.db.dataset.count(), this.db.dataset.count({ where: { withdrawnAt: { not: null } } })]);
    return { all, FROZEN: all - withdrawn, WITHDRAWN: withdrawn };
  }

  async get(id: string): Promise<DatasetView> {
    const held = await this.db.dataset.findUnique({ where: { id }, include: { createdBy: { select: { id: true, name: true } } } });
    if (!held) {
      throw new NotFoundException("DATASET_NOT_FOUND");
    }
    const folder = folderOf(held.name, held.version);
    const rule = held.rule as unknown as Rule;
    const [builds, bySpeaker, phrases, speakers, uses] = await Promise.all([
      this.buildsOf([folder]),
      this.db.datasetItem.groupBy({ by: ["speaker", "role"], where: { datasetId: id }, _count: { _all: true }, _sum: { durationMs: true } }),
      this.db.phrase.findMany({ where: { id: { in: rule.phraseIds } }, select: { id: true, text: true } }),
      this.db.speaker.findMany({ where: { id: { in: rule.speakerIds } }, select: { id: true, code: true } }),
      this.usesOf(id),
    ]);
    const ids = new Map(
      (await this.db.speaker.findMany({ where: { code: { in: bySpeaker.map((one) => one.speaker) } }, select: { id: true, code: true } })).map(
        (one) => [one.code, one.id],
      ),
    );
    const done = builds.get(folder) ?? [];
    return {
      ...this.rowView(held, done[0] ?? null),
      rule: {
        kinds: rule.kinds,
        phrases: phrases.sort((a, b) => a.text.localeCompare(b.text)),
        speakers: speakers.sort((a, b) => a.code.localeCompare(b.code)),
        sources: rule.sources,
        from: rule.from,
        to: rule.to,
      } satisfies DatasetRuleView,
      valShare: held.valShare,
      testShare: held.testShare,
      allowAsr: held.allowAsr,
      manifestSha256: held.manifestSha256,
      manifestBytes: held.manifestBytes,
      speakerRoles: bySpeaker
        .map((one) => ({
          code: one.speaker,
          speakerId: ids.get(one.speaker) ?? null,
          role: one.role,
          kept: false,
          reason: null,
          items: one._count._all,
          seconds: (one._sum.durationMs ?? 0) / MS_PER_S,
        }))
        .sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || a.code.localeCompare(b.code)),
      builds: done.map(buildView),
      machines: [...new Set(done.filter((one) => one.status === "DONE" && one.host).map((one) => one.host as string))].sort(),
      uses,
    };
  }

  /** What the dataset gives the command model and each wake word with recordings in it, and which flags are on. */
  private async usesOf(id: string): Promise<DatasetUseView[]> {
    const [byKind, flags, items] = await Promise.all([
      this.db.datasetItem.groupBy({ by: ["kind", "wakeId"], where: { datasetId: id }, _count: { _all: true } }),
      this.db.datasetUse.findMany({ where: { datasetId: id }, include: { createdBy: { select: { id: true, name: true } } } }),
      this.db.datasetItem.count({ where: { datasetId: id } }),
    ]);
    const wakes = await this.db.phrase.findMany({
      where: { id: { in: byKind.flatMap((one) => (one.wakeId ? [one.wakeId] : [])) } },
      select: { id: true, text: true },
      orderBy: [{ text: "asc" }, { id: "asc" }],
    });
    const count = (kind: PhraseKind, wakeId: string | null) =>
      byKind.filter((one) => one.kind === kind && (wakeId === null || one.wakeId === wakeId)).reduce((sum, one) => sum + one._count._all, 0);
    const view = (target: DatasetUseTarget, wake: { id: string; text: string } | null, said: number, near: number) => {
      const flag = flags.find((one) => one.target === target && one.wakeId === (wake?.id ?? null));
      return { target, wakeId: wake?.id ?? null, wake: wake?.text ?? null, on: Boolean(flag), items, said, near, by: flag?.createdBy ?? null, at: flag?.createdAt.toISOString() ?? null };
    };
    const uses = [view("COMMAND", null, count("COMMAND", null), 0), ...wakes.map((one) => view("WAKE", one, count("WAKE", one.id), count("WAKE_NEAR", one.id)))];
    const rooms = await this.chains.roomsWith(id, uses);
    return uses.map((one, at): DatasetUseView => ({ ...one, roomSeen: rooms[at]?.roomSeen ?? null, testBoards: rooms[at]?.testBoards ?? [] }));
  }

  /** Set the dataset's "Dùng để học" flags to body (KEHOACH 10.9): a withdrawn dataset is flagged for nothing, a wake
   *  word only when the dataset has recordings of it or its look-alikes; one audit row each flag turned. */
  async setUses(id: string, body: SetDatasetUsesDto, viewer: Viewer): Promise<DatasetView> {
    const held = await this.db.dataset.findUnique({ where: { id }, select: { withdrawnAt: true } });
    if (!held) {
      throw new NotFoundException("DATASET_NOT_FOUND");
    }
    if (held.withdrawnAt && (body.command || body.wakeIds.length > 0)) {
      throw new ConflictException("DATASET_WITHDRAWN");
    }
    const offered = await this.db.datasetItem.findMany({ where: { datasetId: id, wakeId: { in: body.wakeIds } }, distinct: ["wakeId"], select: { wakeId: true } });
    if (offered.length !== body.wakeIds.length) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["wakeIds"] });
    }
    const wanted = [...(body.command ? [{ target: "COMMAND" as const, wakeId: null }] : []), ...body.wakeIds.map((wakeId) => ({ target: "WAKE" as const, wakeId }))];
    const keyOf = (one: { target: DatasetUseTarget; wakeId: string | null }) => `${one.target}:${one.wakeId ?? ""}`;
    const turned = await this.db.$transaction(async (tx) => {
      const now = await tx.datasetUse.findMany({ where: { datasetId: id }, select: { id: true, target: true, wakeId: true } });
      const keep = new Set(wanted.map(keyOf));
      const had = new Set(now.map(keyOf));
      const off = now.filter((one) => !keep.has(keyOf(one)));
      const on = wanted.filter((one) => !had.has(keyOf(one)));
      await tx.datasetUse.deleteMany({ where: { id: { in: off.map((one) => one.id) } } });
      await tx.datasetUse.createMany({ data: on.map((one) => ({ datasetId: id, ...one, createdById: viewer.userId })), skipDuplicates: true });
      return [...off.map((one) => ({ target: one.target, wakeId: one.wakeId, on: false })), ...on.map((one) => ({ ...one, on: true }))];
    });
    for (const one of turned) {
      await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.DATASET_USE, subject: AUDIT_SUBJECTS.DATASET, subjectId: id, meta: one });
    }
    return this.get(id);
  }

  async items(id: string, query: ListDatasetItemsDto): Promise<Page<DatasetItemView>> {
    if ((await this.db.dataset.count({ where: { id } })) === 0) {
      throw new NotFoundException("DATASET_NOT_FOUND");
    }
    const where: Prisma.DatasetItemWhereInput = {
      datasetId: id,
      ...(query.role ? { role: query.role } : {}),
      ...(query.speaker ? { speaker: query.speaker } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.datasetItem.findMany({ where, orderBy: [{ role: "asc" }, { speaker: "asc" }, { file: "asc" }], skip: query.skip, take: query.take }),
      this.db.datasetItem.count({ where }),
    ]);
    return {
      rows: rows.map((one) => ({
        id: one.id.toString(),
        sampleId: one.sampleId,
        file: one.file,
        speaker: one.speaker,
        role: one.role,
        source: one.source,
        textSource: one.textSource,
        text: one.text,
        timedWords: Array.isArray(one.words) ? one.words.length : 0,
        durationMs: one.durationMs,
      })),
      total,
    };
  }

  /** The manifest as frozen, for an engineer to read or keep. */
  async manifest(id: string): Promise<{ body: Buffer; folder: string }> {
    const held = await this.db.dataset.findUnique({ where: { id } });
    if (!held) {
      throw new NotFoundException("DATASET_NOT_FOUND");
    }
    const text = await this.minio.text(MANIFEST_BUCKET, held.manifestKey);
    if (text === null) {
      throw new NotFoundException("MANIFEST_MISSING");
    }
    return { body: Buffer.from(text, "utf8"), folder: folderOf(held.name, held.version) };
  }

  /** Queue the copy and split of a dataset on a worker; refused once withdrawn, or when a speaker's consent no longer
   *  allows their role (KEHOACH 10.9). */
  async build(id: string, viewer: Viewer): Promise<DatasetBuildView> {
    const held = await this.db.dataset.findUnique({ where: { id } });
    if (!held) {
      throw new NotFoundException("DATASET_NOT_FOUND");
    }
    if (held.withdrawnAt) {
      throw new ConflictException("DATASET_WITHDRAWN");
    }
    const roles = await this.db.datasetItem.findMany({ where: { datasetId: id }, distinct: ["speaker"], select: { speaker: true, role: true } });
    const speakers = await this.db.speaker.findMany({ where: { code: { in: roles.map((one) => one.speaker) } }, select: { id: true, code: true } });
    const purposes = await this.registry.purposesOf(speakers.map((one) => one.id));
    const idOf = new Map(speakers.map((one) => [one.code, one.id]));
    if (roles.some((one) => !purposes.get(idOf.get(one.speaker) ?? "")?.has(NEEDS[one.role]))) {
      throw new ConflictException("CONSENT_MISSING");
    }
    const folder = folderOf(held.name, held.version);
    const job = await this.jobs.create({ goal: BUILD_GOAL, params: [`${BUILD_PARAM}${folder}`] }, viewer, "dataset");
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DATASET_BUILD,
      subject: AUDIT_SUBJECTS.DATASET,
      subjectId: id,
      meta: { folder, jobId: job.id },
    });
    return { jobId: job.id, status: job.status, host: job.host, reason: job.reason, createdAt: job.createdAt, finishedAt: job.finishedAt };
  }

  /** A voice erased: every dataset holding it is withdrawn and its unfinished builds stopped (KEHOACH 10.9). */
  @OnEvent(VOICE_ERASED, { suppressErrors: false })
  async onVoiceErased(erased: VoiceErased): Promise<number> {
    const held = await this.db.dataset.findMany({
      where: { withdrawnAt: null, items: { some: { speaker: erased.code } } },
      select: { id: true, name: true, version: true },
    });
    if (held.length === 0) {
      return 0;
    }
    const now = new Date();
    const params = held.map((one) => `${BUILD_PARAM}${folderOf(one.name, one.version)}`);
    await this.db.$transaction([
      this.db.dataset.updateMany({ where: { id: { in: held.map((one) => one.id) } }, data: { withdrawnAt: now, withdrawnSpeaker: erased.code } }),
      this.db.job.updateMany({
        where: { goal: BUILD_GOAL, status: "QUEUED", params: { hasSome: params } },
        data: { status: "CANCELLED", reason: "DATASET_WITHDRAWN", finishedAt: now },
      }),
      this.db.job.updateMany({ where: { goal: BUILD_GOAL, status: "RUNNING", params: { hasSome: params } }, data: { status: "CANCELLING" } }),
    ]);
    return held.length;
  }

  // The candidates of body, every speaker placed, every recording labelled or left out with its reason.
  private async choose(body: DatasetRuleDto): Promise<Frozen> {
    const valShare = body.valShare ?? this.shares.val;
    const testShare = body.testShare ?? this.shares.test;
    if (valShare + testShare > 1) {
      throw new BadRequestException("SHARES_TOO_LARGE");
    }
    const rule: Rule = {
      kinds: [...new Set(body.kinds ?? [])].sort(),
      phraseIds: [...new Set(body.phraseIds ?? [])].sort(),
      speakerIds: [...new Set(body.speakerIds ?? [])].sort(),
      sources: [...new Set(body.sources ?? [])].sort(),
      from: body.from ?? null,
      to: body.to ?? null,
    };
    if (rule.from && rule.to && rule.from > rule.to) {
      throw new BadRequestException("DAYS_REVERSED");
    }
    const [latest, candidates] = await Promise.all([
      this.db.dataset.findFirst({ where: { name: body.name }, orderBy: { version: "desc" }, select: { id: true, version: true } }),
      this.candidates(rule),
    ]);
    const earlier = new Map<string, DatasetRole>(
      latest
        ? (await this.db.datasetItem.findMany({ where: { datasetId: latest.id }, distinct: ["speaker"], select: { speaker: true, role: true } })).map(
            (one) => [one.speaker, one.role],
          )
        : [],
    );
    const ids = [...new Set(candidates.map((one) => one.speakerId))];
    const formers = new Map((await this.db.speaker.findMany({ where: { id: { in: ids } }, select: { id: true, formerId: true } })).map((one) => [one.id, one.formerId]));
    const speakers = [
      ...new Map(candidates.map((one) => [one.speakerId, { id: one.speakerId, code: one.code, root: formers.get(one.speakerId) ?? one.speakerId }])).values(),
    ];
    const purposes = await this.registry.purposesOf(speakers.map((one) => one.id));
    const placements = place(body.name, speakers, purposes, earlier, { val: valShare, test: testShare });
    const roleOf = new Map(placements.map((one) => [one.speakerId, one]));
    const leftOut = new Map<string, number>();
    const skip = (reason: string) => leftOut.set(reason, (leftOut.get(reason) ?? 0) + 1);
    const items: Chosen[] = [];
    const files = new Set<string>();
    for (const one of candidates) {
      const placed = roleOf.get(one.speakerId);
      const label = labelOf(one);
      const file = `${one.code}/${one.sha256}.wav`;
      if (!placed?.role) {
        skip(placed?.reason ?? "NO_CONSENT");
      } else if (!label) {
        skip("NO_LABEL");
      } else if (files.has(file)) {
        skip("DUPLICATE");
      } else {
        files.add(file);
        items.push({
          sampleId: one.id,
          file,
          bucket: SAMPLE_BUCKET,
          objectKey: one.objectKey,
          sha256: one.sha256,
          bytes: one.sizeBytes,
          speaker: one.code,
          source: one.source,
          role: placed.role,
          ...label,
          durationMs: one.durationMs,
          kind: one.kind,
          wakeId: one.wakeId,
          wake: one.wakeText,
          room: one.room,
        });
      }
    }
    items.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    return { name: body.name, version: (latest?.version ?? 0) + 1, valShare, testShare, rule, items, placements, leftOut };
  }

  private async candidates(rule: Rule): Promise<Candidate[]> {
    const from = rule.from ? dayWindow(rule.from, this.zone).from : null;
    const to = rule.to ? dayWindow(rule.to, this.zone).to : null;
    const rows = await this.db.sample.findMany({
      where: {
        status: "ACCEPTED",
        speaker: { erasedAt: null },
        ...(rule.kinds.length > 0 ? { phrase: { kind: { in: rule.kinds } } } : {}),
        ...(rule.phraseIds.length > 0 ? { phraseId: { in: rule.phraseIds } } : {}),
        ...(rule.speakerIds.length > 0 ? { speakerId: { in: rule.speakerIds } } : {}),
        ...(rule.sources.length > 0 ? { source: { in: rule.sources } } : {}),
        ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        speakerId: true,
        source: true,
        objectKey: true,
        sha256: true,
        sizeBytes: true,
        durationMs: true,
        transcript: true,
        speaker: { select: { code: true } },
        phrase: { select: { id: true, text: true, kind: true, wakeId: true, wake: { select: { text: true } } } },
        session: { select: { lead: true } },
        deviceId: true,
      },
    });
    return rows.map((one) => ({
      id: one.id,
      speakerId: one.speakerId,
      code: one.speaker.code,
      source: one.source,
      objectKey: one.objectKey,
      sha256: one.sha256,
      sizeBytes: one.sizeBytes,
      durationMs: one.durationMs,
      transcript: one.transcript,
      phraseText: one.phrase ? saidText(one.phrase, one.session?.lead) : null,
      kind: one.phrase?.kind ?? null,
      wakeId: one.phrase?.kind === "WAKE" ? one.phrase.id : (one.phrase?.wakeId ?? null),
      wakeText: one.phrase?.kind === "WAKE" ? one.phrase.text : (one.phrase?.wake?.text ?? null),
      room: one.source === "BOARD" ? one.deviceId : null,
    }));
  }

  private speakerViews(placements: Placement[], items: Chosen[]): DatasetSpeakerView[] {
    const totals = new Map<string, { items: number; ms: number }>();
    for (const one of items) {
      const held = totals.get(one.speaker) ?? { items: 0, ms: 0 };
      totals.set(one.speaker, { items: held.items + 1, ms: held.ms + one.durationMs });
    }
    return placements.map((one) => ({
      code: one.code,
      speakerId: one.speakerId,
      role: one.role,
      kept: one.kept,
      reason: one.reason,
      items: totals.get(one.code)?.items ?? 0,
      seconds: (totals.get(one.code)?.ms ?? 0) / MS_PER_S,
    }));
  }

  private rowView(
    held: Prisma.DatasetGetPayload<{ include: { createdBy: { select: { id: true; name: true } } } }>,
    lastBuild: Job | null,
  ): DatasetRowView {
    const roles = held.roles as unknown as RoleCounts;
    return {
      id: held.id,
      name: held.name,
      version: held.version,
      folder: folderOf(held.name, held.version),
      note: held.note,
      items: ROLES.reduce((sum, role) => sum + roles[role].items, 0),
      speakers: ROLES.reduce((sum, role) => sum + roles[role].speakers, 0),
      seconds: ROLES.reduce((sum, role) => sum + roles[role].ms, 0) / MS_PER_S,
      roles: roleViews(roles),
      createdBy: held.createdBy,
      createdAt: held.createdAt.toISOString(),
      withdrawnAt: held.withdrawnAt?.toISOString() ?? null,
      withdrawnSpeaker: held.withdrawnSpeaker,
      lastBuild: lastBuild ? buildView(lastBuild) : null,
    };
  }

  // The build jobs of each folder, newest first.
  private async buildsOf(folders: string[]): Promise<Map<string, Job[]>> {
    if (folders.length === 0) {
      return new Map();
    }
    const jobs = await this.db.job.findMany({
      where: { goal: BUILD_GOAL, params: { hasSome: folders.map((folder) => `${BUILD_PARAM}${folder}`) } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const out = new Map<string, Job[]>();
    for (const job of jobs) {
      const folder = job.params.find((one) => one.startsWith(BUILD_PARAM))?.slice(BUILD_PARAM.length);
      if (folder) {
        out.set(folder, [...(out.get(folder) ?? []), job]);
      }
    }
    return out;
  }

  private async where(query: ListDatasetsDto): Promise<Prisma.DatasetWhereInput> {
    const term = query.search?.trim();
    const matched = term
      ? (
          await this.db.$queryRaw<{ id: string }[]>`
            SELECT d."id" FROM "Dataset" d
             WHERE ${foldedHas(Prisma.sql`d."name"`, term)} OR ${foldedHas(Prisma.sql`coalesce(d."note", '')`, term)}`
        ).map((one) => one.id)
      : null;
    return {
      ...(query.state === "FROZEN" ? { withdrawnAt: null } : query.state === "WITHDRAWN" ? { withdrawnAt: { not: null } } : {}),
      ...(matched ? { id: { in: matched } } : {}),
    };
  }
}
