import type { Readable } from "node:stream";

import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma, type PhraseKind, type Sample } from "@prisma/client";
import type { Queue } from "bullmq";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { transcriptSchema } from "../../common/generated/transcript.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { QUEUE_TOKEN, type Queues } from "../../queue/queue.module.js";
import { JOB, QUEUE } from "../../queue/queues.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { saidText } from "../recording/slots.js";
import { SAMPLE_BUCKET } from "../speakers/registry.service.js";
import type {
  ListSamplesDto,
  ReviewedSamplesView,
  ReviewSamplesDto,
  SampleCountsView,
  SampleFilterDto,
  SampleView,
} from "./dto/sample.dto.js";

export const SAMPLE_WITH = {
  speaker: { select: { id: true, code: true, name: true } },
  phrase: { select: { id: true, text: true, kind: true } },
  session: { select: { lead: true } },
  reviewedBy: { select: { name: true } },
} as const;

export type HeldSample = Sample & {
  speaker: { id: string; code: string; name: string | null };
  phrase: { id: string; text: string; kind: PhraseKind } | null;
  session: { lead: string | null } | null;
  reviewedBy: { name: string } | null;
};

/** A sample's job: checked against its phrase, or timed by its phrase once a person accepted it. */
export interface SampleJob {
  sampleId: string;
}

interface Part {
  start: number;
  end: number;
}

// One byte range, as a browser asks to seek in audio; anything else is the whole file.
function rangeOf(range: string | undefined, bytes: number): Part | null {
  const asked = /^bytes=(\d*)-(\d*)$/.exec(range ?? "");
  if (!asked || (asked[1] === "" && asked[2] === "")) {
    return null;
  }
  const start = asked[1] === "" ? Math.max(0, bytes - Number(asked[2])) : Number(asked[1]);
  const end = asked[1] === "" || asked[2] === "" ? bytes - 1 : Math.min(Number(asked[2]), bytes - 1);
  return start <= end && start < bytes ? { start, end } : null;
}

/** Samples recorded in sessions: listed, heard through signed links, reviewed by a person (KEHOACH 10.8). */
/** The bus event a sample's id travels on once the check or a person set its status. */
export const SAMPLE_JUDGED = "sample.judged";

@Injectable()
export class SamplesService {
  private readonly acceptCer: number;
  private readonly rejectCer: number;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly links: SignedLinks,
    private readonly audit: AuditService,
    private readonly bus: EventEmitter2,
    @Inject(QUEUE_TOKEN) private readonly queues: Queues,
    config: ConfigService<Env, true>,
  ) {
    this.acceptCer = config.get("SAMPLE_ACCEPT_CER", { infer: true });
    this.rejectCer = config.get("SAMPLE_REJECT_CER", { infer: true });
  }

  private get queue(): Queue {
    return this.queues[QUEUE.samples];
  }

  async list(query: ListSamplesDto): Promise<Page<SampleView>> {
    const where = await this.where(query, query.status);
    const [rows, total] = await Promise.all([
      this.db.sample.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: query.skip, take: query.take, include: SAMPLE_WITH }),
      this.db.sample.count({ where }),
    ]);
    return { rows: rows.map((one) => this.view(one)), total };
  }

  async counts(query: SampleFilterDto): Promise<SampleCountsView> {
    const grouped = await this.db.sample.groupBy({ by: ["status"], where: await this.where(query), _count: { _all: true } });
    const counts: SampleCountsView = { all: 0, PENDING: 0, ACCEPTED: 0, REJECTED: 0, REVIEW: 0, acceptCer: this.acceptCer, rejectCer: this.rejectCer };
    for (const row of grouped) {
      counts.all += row._count._all;
      counts[row.status] += row._count._all;
    }
    return counts;
  }

  async get(id: string): Promise<SampleView> {
    const sample = await this.db.sample.findUnique({ where: { id }, include: SAMPLE_WITH });
    if (!sample) {
      throw new NotFoundException("SAMPLE_NOT_FOUND");
    }
    return this.view(sample);
  }

  /** A sample's WAV, all of it or the byte range asked, when the link's signature opens it. */
  async open(id: string, exp: string, sig: string, range?: string): Promise<{ stream: Readable; bytes: number; range: Part | null; sha256: string; keepS: number }> {
    const keepS = this.links.secondsLeft(this.pathOf(id), Number(exp), sig);
    const sample = keepS > 0 ? await this.db.sample.findUnique({ where: { id } }) : null;
    if (!sample) {
      throw new NotFoundException("SAMPLE_NOT_FOUND");
    }
    const part = rangeOf(range, sample.sizeBytes);
    const stream = await this.minio.read(SAMPLE_BUCKET, sample.objectKey, part?.start ?? 0, part ? part.end - part.start + 1 : undefined);
    if (!stream) {
      throw new NotFoundException("SAMPLE_NOT_FOUND");
    }
    return { stream, bytes: sample.sizeBytes, range: part, sha256: sample.sha256, keepS };
  }

  /** A person's decision on samples: accepting one times it by its phrase; turning one down gives reason PERSON. */
  async review(body: ReviewSamplesDto, viewer: Viewer): Promise<ReviewedSamplesView> {
    const now = new Date();
    const accept = body.decision === "ACCEPT";
    const open = await this.db.sample.findMany({ where: { id: { in: body.ids }, status: { not: "PENDING" } }, select: { id: true, sessionId: true } });
    const ids = open.map((one) => one.id);
    await this.db.sample.updateMany({
      where: { id: { in: ids } },
      data: { status: accept ? "ACCEPTED" : "REJECTED", reason: accept ? null : "PERSON", reviewedById: viewer.userId, reviewedAt: now },
    });
    if (accept) {
      for (const id of ids) {
        await this.queue.add(JOB.phrase, { sampleId: id } satisfies SampleJob, { jobId: `${id}:phrase:${now.getTime()}` });
      }
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.SAMPLE_REVIEW,
      subject: AUDIT_SUBJECTS.SAMPLE,
      subjectId: ids.length === 1 ? (ids[0] ?? "") : `${ids.length} samples`,
      meta: { decision: body.decision, ids },
    });
    for (const sessionId of new Set(open.map((one) => one.sessionId))) {
      this.tell(sessionId);
    }
    for (const id of ids) {
      await this.judged(id);
    }
    return { changed: ids.length };
  }

  /** Queue a sample's check; its id names the job, so a sample waiting already is not queued twice. */
  async ask(sampleId: string): Promise<void> {
    await this.queue.add(JOB.check, { sampleId } satisfies SampleJob, { jobId: sampleId });
  }

  view(sample: HeldSample): SampleView {
    const transcript = transcriptSchema.safeParse(sample.transcript);
    return {
      id: sample.id,
      source: sample.source,
      sessionId: sample.sessionId,
      speaker: sample.speaker,
      phrase: sample.phrase && { ...sample.phrase, text: saidText(sample.phrase, sample.session?.lead) },
      style: sample.style,
      take: sample.take,
      durationMs: sample.durationMs,
      status: sample.status,
      reason: sample.reason,
      heard: sample.heard,
      cer: sample.cer,
      transcript: transcript.success ? transcript.data : null,
      audioLink: this.links.sign(this.pathOf(sample.id)),
      reviewedBy: sample.reviewedBy?.name ?? null,
      createdAt: sample.createdAt.toISOString(),
    };
  }

  /** Tell whoever waits on a sample's judgement, a board's page among them (KEHOACH 10.7), that it was given. */
  async judged(sampleId: string): Promise<void> {
    await this.bus.emitAsync(SAMPLE_JUDGED, sampleId);
  }

  /** Tell staff sockets a session's samples moved, so the recording page and the lists read them again. */
  tell(sessionId: string | null): void {
    this.bus.emit(BOARD_FEED, { feed: "sample", deviceId: "", ownerId: null, active: true, body: { sessionId } } satisfies BoardFeed);
  }

  private pathOf(id: string): string {
    return `/samples/${id}/audio`;
  }

  private async where(query: SampleFilterDto, status?: Sample["status"]): Promise<Prisma.SampleWhereInput> {
    const term = query.search?.trim();
    const matched = term ? await this.matching(term) : null;
    return {
      ...(query.speakerId ? { speakerId: query.speakerId } : {}),
      ...(query.phraseId ? { phraseId: query.phraseId } : {}),
      ...(query.sessionId ? { sessionId: query.sessionId } : {}),
      ...(query.style ? { style: query.style } : {}),
      ...(query.source ? { source: query.source } : {}),
      ...(query.deviceId ? { deviceId: query.deviceId } : {}),
      ...(status ? { status } : {}),
      ...(matched ? { id: { in: matched } } : {}),
    };
  }

  private async matching(term: string): Promise<string[]> {
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT s."id" FROM "Sample" s
        JOIN "Speaker" p ON p."id" = s."speakerId"
        LEFT JOIN "Phrase" f ON f."id" = s."phraseId"
       WHERE ${foldedHas(Prisma.sql`coalesce(f."text", '')`, term)}
          OR ${codeHas(Prisma.sql`p."code"`, term)}
          OR ${foldedHas(Prisma.sql`coalesce(p."name", '')`, term)}`;
    return rows.map((one) => one.id);
  }
}
