import type { Readable } from "node:stream";

import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";

import { bytesVector, dot, SpeakerClient, vectorBytes } from "../../common/speaker.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { RegistryService } from "../speakers/registry.service.js";
import { VOICEPRINT_MADE } from "../speakers/voiceprints.service.js";
import { CAPTURE_BUCKET } from "./capture-intake.service.js";

// Notes scored again are read this many at a time.
const RESCORE_BATCH = 500;

type Print = { speakerId: string; vector: Float32Array };
type Scored = { captureId: string; vector: Float32Array; speakerId: string | null; score: number | null };

/** Who spoke each journal note (KEHOACH 10.18): its embedding by the speaker service, kept per model, and the person of its
 *  board whose voiceprint is nearest once the cosine reaches NOTE_SPEAKER_MIN_SCORE, else nobody. A new voiceprint has the
 *  notes of its person's boards that name nobody, or them, scored again from the kept embeddings, with no network call. */
@Injectable()
export class NoteSpeakersService {
  private readonly log = new Logger(NoteSpeakersService.name);
  private readonly minScore: number;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly speaker: SpeakerClient,
    private readonly registry: RegistryService,
    private readonly bus: EventEmitter2,
    config: ConfigService<Env, true>,
  ) {
    this.minScore = config.get("NOTE_SPEAKER_MIN_SCORE", { infer: true });
  }

  get on(): boolean {
    return this.speaker.url !== undefined;
  }

  /** Embed one note's WAV and score it; a file the service refuses is left unscored, one down or failing throws. */
  async hear(captureId: string, wav: Buffer): Promise<void> {
    const embedded = await this.speaker.embed(wav);
    if ("refused" in embedded) {
      this.log.warn(`note ${captureId} not embedded: ${embedded.refused}`);
      return;
    }
    const capture = await this.db.capture.findUnique({ where: { id: captureId }, select: { deviceId: true } });
    if (!capture) {
      return;
    }
    const vector = vectorBytes(embedded.vector);
    await this.db.noteSpeaker.upsert({
      where: { captureId_model: { captureId, model: embedded.model } },
      update: { vector, speakerId: null, score: null, scoredAt: new Date() },
      create: { captureId, model: embedded.model, vector },
    });
    await this.score(capture.deviceId, embedded.model, [{ captureId, vector: embedded.vector, speakerId: null, score: null }]);
  }

  /** The note-speaker job: the note's WAV read back from the bucket. */
  async job(captureId: string): Promise<void> {
    const capture = await this.db.capture.findUnique({ where: { id: captureId }, select: { noteKey: true } });
    const stream = capture?.noteKey ? await this.minio.read(CAPTURE_BUCKET, capture.noteKey) : null;
    if (stream) {
      await this.hear(captureId, await bytesOf(stream));
    }
  }

  /** Notes with a WAV and no embedding of the model the service runs, newest first, for a sweep to queue. */
  async pending(take: number): Promise<string[]> {
    const model = await this.speaker.model();
    if (!model) {
      return [];
    }
    const rows = await this.db.capture.findMany({
      where: { noteKey: { not: null }, noteSpeakers: { none: { model } } },
      orderBy: { listedAt: "desc" },
      take,
      select: { id: true },
    });
    return rows.map((one) => one.id);
  }

  /** A person's new voiceprint: the notes of each board they are on that name nobody, or them, are scored again. */
  @OnEvent(VOICEPRINT_MADE, { suppressErrors: false })
  async onVoiceprint(speakerId: string): Promise<void> {
    const [boards, prints] = await Promise.all([
      this.db.deviceRecorder.findMany({ where: { speakerId, removedAt: null }, select: { deviceId: true } }),
      this.db.voiceprint.findMany({ where: { speakerId }, select: { model: true } }),
    ]);
    for (const { deviceId } of boards) {
      for (const { model } of prints) {
        let after: string | undefined;
        for (;;) {
          const rows = await this.db.noteSpeaker.findMany({
            where: { model, capture: { deviceId }, OR: [{ speakerId: null }, { speakerId }], ...(after ? { captureId: { gt: after } } : {}) },
            orderBy: { captureId: "asc" },
            take: RESCORE_BATCH,
            select: { captureId: true, vector: true, speakerId: true, score: true },
          });
          if (rows.length === 0) {
            break;
          }
          await this.score(deviceId, model, rows.map((one) => ({ ...one, vector: bytesVector(one.vector) })));
          after = rows[rows.length - 1].captureId;
        }
      }
    }
  }

  // Each note against the voiceprints of its board's people who may be told apart; only the board's own, never another's.
  private async score(deviceId: string, model: string, notes: Scored[]): Promise<void> {
    const prints = await this.printsOf(deviceId, model);
    for (const note of notes) {
      const best = prints.reduce<{ speakerId: string; score: number } | null>((held, one) => {
        const score = dot(note.vector, one.vector);
        return !held || score > held.score ? { speakerId: one.speakerId, score } : held;
      }, null);
      const named = best && best.score >= this.minScore ? best.speakerId : null;
      const score = best?.score ?? null;
      if (named === note.speakerId && score === note.score) {
        continue;
      }
      await this.db.noteSpeaker.updateMany({ where: { captureId: note.captureId, model }, data: { speakerId: named, score, scoredAt: new Date() } });
      await this.tell(note.captureId);
    }
  }

  private async printsOf(deviceId: string, model: string): Promise<Print[]> {
    const people = await this.db.deviceRecorder.findMany({ where: { deviceId, removedAt: null, speaker: { erasedAt: null } }, select: { speakerId: true } });
    const purposes = await this.registry.purposesOf(people.map((one) => one.speakerId));
    const allowed = people.map((one) => one.speakerId).filter((id) => purposes.get(id)?.has("SPEAKER_ID"));
    const rows = await this.db.voiceprint.findMany({ where: { model, speakerId: { in: allowed } }, select: { speakerId: true, vector: true } });
    return rows.map((one) => ({ speakerId: one.speakerId, vector: bytesVector(one.vector) }));
  }

  private async tell(captureId: string): Promise<void> {
    const capture = await this.db.capture.findUnique({ where: { id: captureId }, select: { id: true, deviceId: true, ownerId: true } });
    if (capture) {
      this.bus.emit(BOARD_FEED, {
        feed: "capture",
        deviceId: capture.deviceId,
        ownerId: capture.ownerId,
        active: true,
        body: { id: capture.id },
      } satisfies BoardFeed);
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
