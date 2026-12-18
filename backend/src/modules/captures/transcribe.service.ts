import type { Readable } from "node:stream";

import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";
import { UnrecoverableError, Worker, type Job, type Queue } from "bullmq";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { transcriptSchema, type TranscriptPayload } from "../../common/generated/transcript.js";
import { SpeechClient, cuesOf, plain, timed } from "../../common/speech.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { QUEUE_TOKEN, type Queues } from "../../queue/queue.module.js";
import { JOB, QUEUE } from "../../queue/queues.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { VoiceprintsService } from "../speakers/voiceprints.service.js";
import { CAPTURE_BUCKET, NOTE_STORED } from "./capture-intake.service.js";
import { NoteSpeakersService } from "./note-speakers.service.js";

const MS_PER_S = 1000;
// A transcript's model names the hearing model, then the aligning one after this mark (KEHOACH 10.8).
const MODEL_JOIN = "|";
// Put in the aligner's place when it refused the words, so the sweep does not ask again.
const UNALIGNED = "unaligned";
// A sweep queues this many notes at most; the rest wait for the next one.
const SWEEP_BATCH = 200;
// The lines a cue shows at most: line.count of contracts/subtitle.yaml.
const CUE_LINES_MAX = 2;

interface NoteJob {
  captureId: string;
}

interface VoiceprintJob {
  sessionId: string;
}

/** The transcribe queue of KEHOACH 10.8 for journal notes: each note's WAV goes to the asr service and its words onto the
 *  capture at once, then a realign job puts the align service's times on them. The same WAV goes to the speaker service
 *  meanwhile, and the queue makes voiceprints too (KEHOACH 10.18). One job at a time, as each service runs one. */
@Injectable()
export class TranscribeService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(TranscribeService.name);
  private readonly asrUrl: string | undefined;
  private readonly timeoutMs: number;
  private readonly sweepMs: number;
  private readonly prefix: string;
  private worker: Worker<NoteJob | VoiceprintJob> | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly redis: RedisService,
    private readonly bus: EventEmitter2,
    private readonly audit: AuditService,
    private readonly speech: SpeechClient,
    private readonly noteSpeakers: NoteSpeakersService,
    private readonly voiceprints: VoiceprintsService,
    @Inject(QUEUE_TOKEN) private readonly queues: Queues,
    config: ConfigService<Env, true>,
  ) {
    this.asrUrl = config.get("ASR_URL", { infer: true });
    this.timeoutMs = config.get("ASR_TIMEOUT_SECONDS", { infer: true }) * MS_PER_S;
    this.sweepMs = config.get("TRANSCRIBE_SWEEP_SECONDS", { infer: true }) * MS_PER_S;
    this.prefix = config.get("QUEUE_PREFIX", { infer: true });
  }

  private get queue(): Queue {
    return this.queues[QUEUE.transcribe];
  }

  onApplicationBootstrap(): void {
    if (!this.asrUrl) {
      this.log.warn("no ASR_URL: notes stay without words");
      return;
    }
    this.worker = new Worker<NoteJob | VoiceprintJob>(QUEUE.transcribe, (job) => this.run(job), {
      connection: this.redis.client,
      prefix: this.prefix,
      concurrency: 1,
    });
    this.worker.on("failed", (job, error) => this.log.warn(`${job?.name ?? "job"} ${JSON.stringify(job?.data ?? {})} failed: ${error.message}`));
    this.timer = setInterval(() => void this.sweep(), this.sweepMs);
    this.timer.unref();
    void this.sweep();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.worker?.close();
  }

  private run(job: Job<NoteJob | VoiceprintJob>): Promise<void> {
    if (job.name === JOB.voiceprint) {
      return this.voiceprints.make(job.data as VoiceprintJob);
    }
    const note = job as Job<NoteJob>;
    return job.name === JOB.realign ? this.realign(note) : job.name === JOB.noteSpeaker ? this.noteSpeakers.job(note.data.captureId) : this.hear(note);
  }

  @OnEvent(NOTE_STORED)
  async onNote(captureId: string): Promise<void> {
    await this.ask(captureId).catch((error: Error) => this.log.warn(`note ${captureId} not queued: ${error.message}`));
  }

  /** Queue a capture's note; the capture id names the job, so a note waiting already is not queued twice. */
  async ask(captureId: string): Promise<void> {
    if (!this.asrUrl) {
      return;
    }
    await this.enqueue(JOB.note, captureId, captureId);
  }

  // The job id names the note, so one waiting already is not queued twice; a finished one, done or failed, keeps its id
  // and is cleared, or a note left without words would never be heard again.
  private async enqueue(name: string, captureId: string, jobId: string): Promise<void> {
    const held = await this.queue.getJob(jobId);
    const state = held ? await held.getState() : undefined;
    if (held && (state === "completed" || state === "failed")) {
      await held.remove();
    }
    await this.queue.add(name, { captureId } satisfies NoteJob, { jobId });
  }

  /** Queue every note still without words, the newest first, as many as one sweep takes; with an aligner, also every note
   *  whose words kept Whisper's times because it was heard while the aligner was away (KEHOACH 10.8). */
  async sweep(): Promise<void> {
    try {
      const notes = await this.db.capture.findMany({
        where: { noteKey: { not: null }, transcript: { equals: Prisma.DbNull } },
        orderBy: { listedAt: "desc" },
        take: SWEEP_BATCH,
        select: { id: true },
      });
      for (const note of notes) {
        await this.ask(note.id);
      }
      // A note heard while the speaker service was away, or before its extractor changed, gets its speaker now.
      if (this.noteSpeakers.on) {
        for (const id of await this.noteSpeakers.pending(SWEEP_BATCH)) {
          await this.enqueue(JOB.noteSpeaker, id, `${JOB.noteSpeaker}-${id}`);
        }
        await this.voiceprints.sweep();
      }
      if (!this.speech.aligns) {
        return;
      }
      const unaligned = await this.db.capture.findMany({
        where: {
          noteKey: { not: null },
          transcript: { path: ["source"], equals: "ASR" },
          NOT: { transcript: { path: ["model"], string_contains: MODEL_JOIN } },
        },
        orderBy: { listedAt: "desc" },
        take: SWEEP_BATCH,
        select: { id: true },
      });
      for (const note of unaligned) {
        await this.enqueue(JOB.realign, note.id, `${JOB.realign}-${note.id}`);
      }
    } catch (error) {
      this.log.warn(`sweep of notes without words failed: ${(error as Error).message}`);
    }
  }

  /** Put a person's cues on a note, as many as they cut it into: the whole recording is aligned to them, and their times and
   *  source PERSON replace the old ones; nothing is kept when the aligner does not find every cue said (KEHOACH 10.8). */
  async edit(viewer: Viewer, captureId: string, texts: string[]): Promise<TranscriptPayload> {
    const capture = await this.db.capture.findUnique({
      where: { id: captureId },
      select: { id: true, deviceId: true, noteKey: true, transcript: true, ownerId: true },
    });
    const held = transcriptSchema.safeParse(capture?.transcript);
    if (!capture?.noteKey || !held.success) {
      throw new NotFoundException("TRANSCRIPT_NOT_FOUND");
    }
    const lines = texts.map((text) => text.trim().split("\n").map((line) => line.trim()));
    if (lines.some((cue) => cue.length > CUE_LINES_MAX)) {
      throw new BadRequestException("CUE_LINES_TOO_MANY");
    }
    const cues = lines.map((cue) => cue.join("\n"));
    const stream = await this.minio.read(CAPTURE_BUCKET, capture.noteKey);
    if (!stream) {
      throw new NotFoundException("TRANSCRIPT_NOT_FOUND");
    }
    const aligned = await this.speech.align(await bytesOf(stream), cues);
    const placed = aligned && cuesOf(cues, aligned);
    if (!placed) {
      throw new UnprocessableEntityException("ALIGN_FAILED");
    }
    const checked = transcriptSchema.safeParse({ text: plain(cues), source: "PERSON", model: aligned.model, ...placed });
    if (!checked.success) {
      throw new UnprocessableEntityException("ALIGN_FAILED");
    }
    await this.db.capture.update({
      where: { id: capture.id },
      data: { transcript: checked.data as unknown as Prisma.InputJsonValue, noteText: checked.data.text },
    });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.TRANSCRIPT_EDIT,
      subject: AUDIT_SUBJECTS.CAPTURE,
      subjectId: capture.id,
      meta: { cues: cues.length, changed: cues.filter((text) => !held.data.segments.some((cue) => cue.text === text)).length },
    });
    this.tell(capture);
    return checked.data;
  }

  private tell(capture: { id: string; deviceId: string; ownerId: string | null }): void {
    this.bus.emit(BOARD_FEED, {
      feed: "capture",
      deviceId: capture.deviceId,
      ownerId: capture.ownerId,
      active: true,
      body: { id: capture.id },
    } satisfies BoardFeed);
  }

  // Words a note has by now, a person's correction among them, are never heard over.
  private async hear(job: Job<NoteJob>): Promise<void> {
    const capture = await this.db.capture.findUnique({
      where: { id: job.data.captureId },
      select: { id: true, deviceId: true, noteKey: true, transcript: true, ownerId: true },
    });
    if (!capture?.noteKey || capture.transcript !== null) {
      return;
    }
    const stream = await this.minio.read(CAPTURE_BUCKET, capture.noteKey);
    if (!stream) {
      throw new UnrecoverableError("NOTE_MISSING");
    }
    const wav = await bytesOf(stream);
    // Who spoke goes to the speaker service while asr hears the words; a failure there leaves it to the sweep.
    const voiced = this.noteSpeakers.on
      ? this.noteSpeakers.hear(capture.id, wav).catch((error: Error) => this.log.warn(`note ${capture.id} speaker not scored: ${error.message}`))
      : Promise.resolve();
    try {
      await this.words(capture, wav);
    } finally {
      await voiced;
    }
  }

  // The asr service's words onto a note that has none yet.
  private async words(capture: { id: string; deviceId: string; ownerId: string | null }, wav: Buffer): Promise<void> {
    const answer = await fetch(`${this.asrUrl}/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "audio/wav" },
      body: new Uint8Array(wav),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const body = (await answer.json().catch(() => null)) as unknown;
    // A file the service refuses is refused again on every try.
    if (answer.status >= 400 && answer.status < 500) {
      throw new UnrecoverableError(`ASR_REFUSED ${JSON.stringify(body)}`);
    }
    if (!answer.ok) {
      throw new Error(`ASR_FAILED ${answer.status}`);
    }
    const checked = transcriptSchema.safeParse(body);
    if (!checked.success) {
      throw new UnrecoverableError("TRANSCRIPT_INVALID");
    }
    const heard = checked.data;
    const kept = await this.db.capture.updateMany({
      where: { id: capture.id, transcript: { equals: Prisma.DbNull } },
      data: { transcript: heard as unknown as Prisma.InputJsonValue, noteText: heard.text },
    });
    if (kept.count === 0) {
      return;
    }
    this.tell(capture);
    // The words show at once; the aligner's times follow, as the aligner takes many times longer (KEHOACH 10.8).
    if (this.speech.aligns && heard.segments.length > 0) {
      await this.enqueue(JOB.realign, capture.id, `${JOB.realign}-${capture.id}`);
    }
  }

  /** Align a note's words the asr service gave; its words stay, only their times change, and only while the note still holds
   *  those words, not a person's correction. A refusal marks the model so the note is not asked again; an aligner that is
   *  down fails the job, and a later sweep queues it again. */
  private async realign(job: Job<NoteJob>): Promise<void> {
    const capture = await this.db.capture.findUnique({
      where: { id: job.data.captureId },
      select: { id: true, deviceId: true, noteKey: true, transcript: true, ownerId: true },
    });
    const heard = capture?.transcript as TranscriptPayload | null | undefined;
    if (!capture?.noteKey || !heard || heard.source !== "ASR" || heard.model.includes(MODEL_JOIN)) {
      return;
    }
    const stream = await this.minio.read(CAPTURE_BUCKET, capture.noteKey);
    if (!stream) {
      throw new UnrecoverableError("NOTE_MISSING");
    }
    const aligned = await this.speech.align(await bytesOf(stream), heard.segments.map((line) => line.text));
    const timedAgain = aligned ? transcriptSchema.safeParse({ ...timed(heard, aligned), model: `${heard.model}${MODEL_JOIN}${aligned.model}` }) : null;
    const transcript = timedAgain?.success ? timedAgain.data : { ...heard, model: `${heard.model}${MODEL_JOIN}${UNALIGNED}` };
    const kept = await this.db.capture.updateMany({
      where: {
        id: capture.id,
        AND: [{ transcript: { path: ["source"], equals: "ASR" } }, { transcript: { path: ["text"], equals: heard.text } }],
        NOT: { transcript: { path: ["model"], string_contains: MODEL_JOIN } },
      },
      data: { transcript: transcript as unknown as Prisma.InputJsonValue },
    });
    if (kept.count > 0) {
      this.tell(capture);
    }
  }
}

async function bytesOf(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream as AsyncIterable<Buffer>) {
    parts.push(part);
  }
  return Buffer.concat(parts);
}
