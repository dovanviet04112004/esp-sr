import type { Readable } from "node:stream";

import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma, type SampleStatus } from "@prisma/client";
import { UnrecoverableError, Worker, type Job } from "bullmq";

import type { TranscriptPayload } from "../../common/generated/transcript.js";
import { SpeechClient } from "../../common/speech.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { JOB, QUEUE } from "../../queue/queues.js";
import { saidText } from "../recording/slots.js";
import { SAMPLE_BUCKET } from "../speakers/registry.service.js";
import { SamplesService, type SampleJob } from "./samples.service.js";

const MS_PER_S = 1000;
// A sweep queues this many waiting samples at most; the rest wait for the next one.
const SWEEP_BATCH = 200;

async function bytesOf(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream as AsyncIterable<Buffer>) {
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** The samples queue of KEHOACH 10.8: each sample is heard and compared with its phrase by the asr service, ranked by
 *  CER, and an accepted one is timed by its phrase through the aligner. One sample at a time, as the service runs one. */
@Injectable()
export class SampleCheck implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SampleCheck.name);
  private readonly acceptCer: number;
  private readonly rejectCer: number;
  private readonly sweepMs: number;
  private readonly prefix: string;
  private worker: Worker<SampleJob> | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly redis: RedisService,
    private readonly speech: SpeechClient,
    private readonly samples: SamplesService,
    config: ConfigService<Env, true>,
  ) {
    this.acceptCer = config.get("SAMPLE_ACCEPT_CER", { infer: true });
    this.rejectCer = config.get("SAMPLE_REJECT_CER", { infer: true });
    this.sweepMs = config.get("TRANSCRIBE_SWEEP_SECONDS", { infer: true }) * MS_PER_S;
    this.prefix = config.get("QUEUE_PREFIX", { infer: true });
  }

  onApplicationBootstrap(): void {
    if (!this.speech.asrUrl) {
      this.log.warn("no ASR_URL: samples stay waiting for their check");
      return;
    }
    this.worker = new Worker<SampleJob>(QUEUE.samples, (job) => (job.name === JOB.phrase ? this.phrase(job) : this.check(job)), {
      connection: this.redis.client,
      prefix: this.prefix,
      concurrency: 1,
    });
    this.worker.on("failed", (job, error) => this.log.warn(`sample ${job?.data.sampleId ?? "?"} not checked: ${error.message}`));
    this.timer = setInterval(() => void this.sweep(), this.sweepMs);
    this.timer.unref();
    void this.sweep();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.worker?.close();
  }

  // Samples recorded while the asr service was down wait as PENDING; a sweep queues them again.
  private async sweep(): Promise<void> {
    try {
      const waiting = await this.db.sample.findMany({ where: { status: "PENDING" }, orderBy: { createdAt: "asc" }, take: SWEEP_BATCH, select: { id: true } });
      for (const one of waiting) {
        await this.samples.ask(one.id);
      }
    } catch (error) {
      this.log.warn(`sweep of waiting samples failed: ${(error as Error).message}`);
    }
  }

  private async check(job: Job<SampleJob>): Promise<void> {
    const sample = await this.db.sample.findUnique({ where: { id: job.data.sampleId }, include: { phrase: { select: { text: true, kind: true } }, session: { select: { lead: true } } } });
    if (!sample || sample.status !== "PENDING") {
      return;
    }
    if (!sample.phrase) {
      throw new UnrecoverableError("SAMPLE_WITHOUT_PHRASE");
    }
    const wav = await this.wavOf(sample.objectKey);
    const said = saidText(sample.phrase, sample.session?.lead);
    const checked = await this.speech.check(wav, said);
    if ("refused" in checked) {
      throw new UnrecoverableError(`ASR_REFUSED ${checked.refused}`);
    }
    // A passage gives a voiceprint the right person's voice, not every word, and a board may show an older passage (KEHOACH 10.18).
    const passage = sample.phrase.kind === "PASSAGE";
    const status: SampleStatus =
      checked.heard === ""
        ? "REJECTED"
        : passage || checked.cer <= this.acceptCer
          ? "ACCEPTED"
          : checked.cer >= this.rejectCer
            ? "REJECTED"
            : "REVIEW";
    const reason = status !== "REJECTED" ? null : checked.heard === "" ? "NOTHING_HEARD" : "WRONG_WORDS";
    const transcript = status === "ACCEPTED" ? ((await this.byPhrase(wav, said)) ?? checked.transcript) : checked.transcript;
    await this.db.sample.update({
      where: { id: sample.id },
      data: { status, reason, heard: checked.heard, cer: checked.cer, transcript: transcript as unknown as Prisma.InputJsonValue },
    });
    await this.closeWhenFull(sample.sessionId);
    this.samples.tell(sample.sessionId);
    await this.samples.judged(sample.id);
  }

  // A person accepted the sample: its words are the phrase's, timed by the aligner when it can place them.
  private async phrase(job: Job<SampleJob>): Promise<void> {
    const sample = await this.db.sample.findUnique({ where: { id: job.data.sampleId }, include: { phrase: { select: { text: true, kind: true } }, session: { select: { lead: true } } } });
    if (!sample?.phrase || sample.status !== "ACCEPTED") {
      return;
    }
    const transcript = await this.byPhrase(await this.wavOf(sample.objectKey), saidText(sample.phrase, sample.session?.lead));
    if (transcript) {
      await this.db.sample.update({ where: { id: sample.id }, data: { transcript: transcript as unknown as Prisma.InputJsonValue } });
      this.samples.tell(sample.sessionId);
    }
  }

  // The phrase's words timed in the sample, source PHRASE; null when the aligner is away or cannot place them.
  private async byPhrase(wav: Buffer, text: string): Promise<TranscriptPayload | null> {
    if (!this.speech.aligns) {
      return null;
    }
    try {
      const aligned = await this.speech.align(wav, [text]);
      const words = aligned?.lines[0]?.words ?? [];
      if (!aligned || words.length === 0) {
        return null;
      }
      const startMs = words[0].startMs;
      const endMs = words[words.length - 1].endMs;
      return { text, source: "PHRASE", model: aligned.model, segments: [{ startMs, endMs, text }], words: words.map((word) => ({ ...word, segment: 0 })) };
    } catch (error) {
      this.log.warn(`a sample keeps the asr times: ${(error as Error).message}`);
      return null;
    }
  }

  // A session is done once every phrase, style and take holds a sample accepted or waiting for a person.
  private async closeWhenFull(sessionId: string | null): Promise<void> {
    const session = sessionId ? await this.db.recordingSession.findUnique({ where: { id: sessionId } }) : null;
    if (!session || session.closedAt) {
      return;
    }
    const held = await this.db.sample.findMany({
      where: { sessionId: session.id, status: { in: ["ACCEPTED", "REVIEW"] } },
      select: { phraseId: true, style: true, take: true },
      distinct: ["phraseId", "style", "take"],
    });
    if (held.length >= session.phraseIds.length * session.styles.length * session.takes) {
      await this.db.recordingSession.updateMany({ where: { id: session.id, closedAt: null }, data: { closedAt: new Date() } });
    }
  }

  private async wavOf(key: string): Promise<Buffer> {
    const stream = await this.minio.read(SAMPLE_BUCKET, key);
    if (!stream) {
      throw new UnrecoverableError("SAMPLE_FILE_MISSING");
    }
    return bytesOf(stream);
  }
}
