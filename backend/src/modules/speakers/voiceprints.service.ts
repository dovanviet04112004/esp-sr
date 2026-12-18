import type { Readable } from "node:stream";

import { Inject, Injectable, Logger } from "@nestjs/common";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";

import { SpeakerClient, unitSum, vectorBytes } from "../../common/speaker.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { PrismaService } from "../../database/prisma.service.js";
import { QUEUE_TOKEN, type Queues } from "../../queue/queue.module.js";
import { JOB, QUEUE } from "../../queue/queues.js";
import { CONSENT_REVOKED, RegistryService, SAMPLE_BUCKET, VOICE_ERASED, type VoiceErased } from "./registry.service.js";

/** Told with the speaker's id once they have a new voiceprint, for the notes of their boards to be scored again. */
export const VOICEPRINT_MADE = "speaker.voiceprint_made";
// A sweep queues this many voiceprints at most; the rest wait for the next one.
const SWEEP_BATCH = 50;

interface VoiceprintJob {
  sessionId: string;
}

/** The server path's voiceprints (KEHOACH 10.18): once every passage of an enrolment holds a sample not turned down, the
 *  speaker service embeds each one, and their unit sum is kept per person and model. Erasing a voice, or revoking the
 *  consent to be told apart, drops the person's voiceprints and their name on every note. */
@Injectable()
export class VoiceprintsService {
  private readonly log = new Logger(VoiceprintsService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly speaker: SpeakerClient,
    private readonly registry: RegistryService,
    private readonly bus: EventEmitter2,
    @Inject(QUEUE_TOKEN) private readonly queues: Queues,
  ) {}

  /** A sample of an enrolment was judged: once its passages all hold one, the voiceprint is queued. */
  async whenEnrolled(sessionId: string): Promise<void> {
    if (this.speaker.url && (await this.passagesHeld(sessionId)) !== null) {
      await this.queue(sessionId);
    }
  }

  /** Enrolments whose passages are all held while the person has no voiceprint of the model the service runs: a model
   *  swapped, or a job that failed, is made up for without anyone reading again. */
  async sweep(): Promise<void> {
    const model = await this.speaker.model();
    if (!model) {
      return;
    }
    const sessions = await this.db.recordingSession.findMany({
      where: { purpose: "ENROL", speaker: { erasedAt: null, voiceprints: { none: { model } } } },
      orderBy: { openedAt: "desc" },
      take: SWEEP_BATCH,
      select: { id: true },
    });
    for (const { id } of sessions) {
      await this.whenEnrolled(id);
    }
  }

  /** The voiceprint of one enrolment's passages; a refused file is left out, and none left makes no voiceprint. */
  async make(job: VoiceprintJob): Promise<void> {
    const held = await this.passagesHeld(job.sessionId);
    if (!held) {
      return;
    }
    const vectors: Float32Array[] = [];
    let model: string | null = null;
    for (const sample of held.samples) {
      const stream = await this.minio.read(SAMPLE_BUCKET, sample.objectKey);
      if (!stream) {
        continue;
      }
      const embedded = await this.speaker.embed(await bytesOf(stream));
      if ("refused" in embedded) {
        this.log.warn(`sample ${sample.id} not embedded: ${embedded.refused}`);
        continue;
      }
      model = embedded.model;
      vectors.push(embedded.vector);
    }
    if (!model || vectors.length === 0) {
      return;
    }
    const vector = unitSum(vectors);
    const kept = {
      vector: vectorBytes(vector),
      dims: vector.length,
      speechMs: held.samples.reduce((sum, one) => sum + one.durationMs, 0),
      sampleIds: held.samples.map((one) => one.id),
      sessionId: job.sessionId,
    };
    await this.db.voiceprint.upsert({
      where: { speakerId_model: { speakerId: held.speakerId, model } },
      update: { ...kept, createdAt: new Date() },
      create: { speakerId: held.speakerId, model, ...kept },
    });
    await this.bus.emitAsync(VOICEPRINT_MADE, held.speakerId);
  }

  /** An erased voice leaves no voiceprint and no note in its name. Answers no dataset withdrawn. */
  @OnEvent(VOICE_ERASED, { suppressErrors: false })
  async onErased(erased: VoiceErased): Promise<number> {
    const speaker = await this.db.speaker.findUnique({ where: { code: erased.code }, select: { id: true } });
    if (speaker) {
      await this.forget(speaker.id);
    }
    return 0;
  }

  /** A revoked consent that leaves no consent to be told apart drops the person's voiceprints and names (KEHOACH 10.14). */
  @OnEvent(CONSENT_REVOKED, { suppressErrors: false })
  async onRevoked(speakerId: string): Promise<void> {
    if (!(await this.registry.purposesOf([speakerId])).get(speakerId)?.has("SPEAKER_ID")) {
      await this.forget(speakerId);
    }
  }

  private async forget(speakerId: string): Promise<void> {
    await this.db.$transaction([
      this.db.voiceprint.deleteMany({ where: { speakerId } }),
      this.db.noteSpeaker.updateMany({ where: { speakerId }, data: { speakerId: null, score: null } }),
    ]);
  }

  private async queue(sessionId: string): Promise<void> {
    const jobId = `${JOB.voiceprint}-${sessionId}`;
    const queue = this.queues[QUEUE.transcribe];
    const waiting = await queue.getJob(jobId);
    const state = waiting ? await waiting.getState() : undefined;
    if (waiting && (state === "completed" || state === "failed")) {
      await waiting.remove();
    }
    await queue.add(JOB.voiceprint, { sessionId } satisfies VoiceprintJob, { jobId });
  }

  // The newest sample of each passage slot of an enrolment, when every one is accepted or waits for a person; else null.
  private async passagesHeld(sessionId: string) {
    const session = await this.db.recordingSession.findUnique({
      where: { id: sessionId },
      select: { purpose: true, speakerId: true, phraseIds: true, speaker: { select: { erasedAt: true } } },
    });
    if (session?.purpose !== "ENROL" || session.speaker.erasedAt) {
      return null;
    }
    const passages = await this.db.phrase.findMany({ where: { id: { in: session.phraseIds }, kind: "PASSAGE" }, select: { id: true } });
    if (passages.length === 0) {
      return null;
    }
    const samples = await this.db.sample.findMany({
      where: { sessionId, phraseId: { in: passages.map((one) => one.id) } },
      orderBy: { createdAt: "desc" },
      select: { id: true, phraseId: true, status: true, objectKey: true, durationMs: true },
    });
    const newest = passages.map((passage) => samples.find((one) => one.phraseId === passage.id));
    if (newest.some((one) => !one || (one.status !== "ACCEPTED" && one.status !== "REVIEW"))) {
      return null;
    }
    return { speakerId: session.speakerId, samples: newest.flatMap((one) => (one ? [one] : [])) };
  }
}

async function bytesOf(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream as AsyncIterable<Buffer>) {
    parts.push(part);
  }
  return Buffer.concat(parts);
}
