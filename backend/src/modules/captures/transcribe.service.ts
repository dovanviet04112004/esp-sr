import type { Readable } from "node:stream";

import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";
import { UnrecoverableError, Worker, type Job, type Queue } from "bullmq";

import { transcriptSchema } from "../../common/generated/transcript.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { QUEUE_TOKEN, type Queues } from "../../queue/queue.module.js";
import { JOB, QUEUE } from "../../queue/queues.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { CAPTURE_BUCKET, NOTE_STORED } from "./capture-intake.service.js";

const MS_PER_S = 1000;
// A sweep queues this many notes at most; the rest wait for the next one.
const SWEEP_BATCH = 200;

interface NoteJob {
  captureId: string;
}

/** The transcribe queue of KEHOACH 10.8 for journal notes: each note's WAV goes to the asr service, and its words, timed to
 *  the millisecond, come back onto the capture. One note at a time, as the service runs one. */
@Injectable()
export class TranscribeService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(TranscribeService.name);
  private readonly asrUrl: string | undefined;
  private readonly timeoutMs: number;
  private readonly sweepMs: number;
  private readonly prefix: string;
  private worker: Worker<NoteJob> | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly redis: RedisService,
    private readonly bus: EventEmitter2,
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
    this.worker = new Worker<NoteJob>(QUEUE.transcribe, (job) => this.hear(job), {
      connection: this.redis.client,
      prefix: this.prefix,
      concurrency: 1,
    });
    this.worker.on("failed", (job, error) => this.log.warn(`note ${job?.data.captureId ?? "?"} not heard: ${error.message}`));
    this.timer = setInterval(() => void this.sweep(), this.sweepMs);
    this.timer.unref();
    void this.sweep();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.worker?.close();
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
    const held = await this.queue.getJob(captureId);
    // A failed job keeps its id, so it is cleared for the note to be tried again.
    if (held && (await held.isFailed())) {
      await held.remove();
    }
    await this.queue.add(JOB.note, { captureId } satisfies NoteJob, { jobId: captureId });
  }

  /** Queue every note still without words, the newest first, as many as one sweep takes. */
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
    } catch (error) {
      this.log.warn(`sweep of notes without words failed: ${(error as Error).message}`);
    }
  }

  private async hear(job: Job<NoteJob>): Promise<void> {
    const capture = await this.db.capture.findUnique({
      where: { id: job.data.captureId },
      select: { id: true, deviceId: true, noteKey: true, device: { select: { ownerId: true } } },
    });
    if (!capture?.noteKey) {
      return;
    }
    const stream = await this.minio.read(CAPTURE_BUCKET, capture.noteKey);
    if (!stream) {
      throw new UnrecoverableError("NOTE_MISSING");
    }
    const answer = await fetch(`${this.asrUrl}/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "audio/wav" },
      body: new Uint8Array(await bytesOf(stream)),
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
    await this.db.capture.update({
      where: { id: capture.id },
      data: { transcript: checked.data as unknown as Prisma.InputJsonValue, noteText: checked.data.text },
    });
    this.bus.emit(BOARD_FEED, {
      feed: "capture",
      deviceId: capture.deviceId,
      ownerId: capture.device.ownerId,
      active: true,
      body: { id: capture.id },
    } satisfies BoardFeed);
  }
}

async function bytesOf(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream as AsyncIterable<Buffer>) {
    parts.push(part);
  }
  return Buffer.concat(parts);
}
