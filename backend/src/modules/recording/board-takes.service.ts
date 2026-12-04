import { createHash, randomUUID } from "node:crypto";

import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import type { BoardTake } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { EventPayload } from "../../common/generated/event.js";
import type { RecordPayload } from "../../common/generated/record.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { SamplesService } from "../samples/samples.service.js";
import { RegistryService, SAMPLE_BUCKET } from "../speakers/registry.service.js";
import { TAKE_MISSED, type BoardTakeView, type UploadSampleDto } from "./dto/recording.dto.js";
import { readWav, type WavFacts } from "./wav.js";

const MS_PER_S = 1000;
// RECORD_SAMPLE's seconds stay inside device_cmd.schema.json's bound.
const CONTRACT_MAX_SECONDS = 30;
// The ERROR codes a board answers a RECORD_SAMPLE with (KEHOACH 3.19).
const TAKE_ERRORS = new Set(["VISION_BUSY", "SAMPLE_UNSUPPORTED", "SAMPLE_FAIL"]);
// A slot holds once a sample is accepted, waits for a person, or is still being checked.
const HOLDING: readonly string[] = ["ACCEPTED", "REVIEW", "PENDING"];
// Storing a WAV of up to 30 s sits inside the transaction that claims the take.
const KEEP_TIMEOUT_MS = 30_000;

type Slot = Pick<UploadSampleDto, "phraseId" | "style" | "take">;

/** How a take reads: ASKED past its seconds and the slack is missed. */
export function takeView(take: BoardTake, slackS: number, now = new Date()): BoardTakeView {
  const expiresAt = new Date(take.askedAt.getTime() + (take.seconds + slackS) * MS_PER_S);
  return {
    id: take.id,
    phraseId: take.phraseId,
    style: take.style,
    take: take.take,
    seconds: take.seconds,
    state: take.state === "ASKED" && now > expiresAt ? TAKE_MISSED : take.state,
    reason: take.reason,
    sampleId: take.sampleId,
    askedAt: take.askedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

function factsOf(file: Buffer): WavFacts | null {
  try {
    return readWav(file);
  } catch {
    return null;
  }
}

/** Samples through a board's microphone (KEHOACH 10.7): a press of Thu sends RECORD_SAMPLE, and the board's SAMPLE
 *  record, a journal entry without a picture, becomes a Sample of the session. */
@Injectable()
export class BoardTakesService {
  private readonly log = new Logger(BoardTakesService.name);
  private readonly seconds: number;
  readonly slackS: number;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly mqtt: MqttService,
    private readonly registry: RegistryService,
    private readonly samples: SamplesService,
    config: ConfigService<Env, true>,
  ) {
    this.seconds = Math.min(config.get("SAMPLE_MAX_SECONDS", { infer: true }), CONTRACT_MAX_SECONDS);
    this.slackS = config.get("SAMPLE_BOARD_SLACK_SECONDS", { infer: true });
  }

  /** Ask the session's board to record one slot; one take runs on a board at a time. */
  async ask(sessionId: string, slot: UploadSampleDto, viewer: Viewer): Promise<BoardTakeView> {
    const session = await this.db.recordingSession.findUnique({ where: { id: sessionId }, include: { device: true } });
    if (!session) {
      throw new NotFoundException("SESSION_NOT_FOUND");
    }
    if (session.closedAt) {
      throw new ConflictException("SESSION_CLOSED");
    }
    if (session.source !== "BOARD" || !session.device) {
      throw new ConflictException("SESSION_NOT_BOARD");
    }
    if (!session.phraseIds.includes(slot.phraseId) || !session.styles.includes(slot.style) || slot.take > session.takes) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["phraseId", "style", "take"] });
    }
    if (await this.slotHeld(sessionId, slot)) {
      throw new ConflictException("SLOT_TAKEN");
    }
    if (!(await this.registry.mayRecord(session.speakerId))) {
      throw new ConflictException("CONSENT_MISSING");
    }
    const { device } = session;
    if (device.status !== "ACTIVE") {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (!device.online) {
      throw new ConflictException("DEVICE_OFFLINE");
    }
    const take = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`board-take:${device.deviceId}`}))`;
      const running = await tx.boardTake.findMany({ where: { deviceId: device.deviceId, state: "ASKED" } });
      if (running.some((one) => takeView(one, this.slackS).state === "ASKED")) {
        throw new ConflictException("BOARD_BUSY");
      }
      return tx.boardTake.create({
        data: {
          sessionId,
          deviceId: device.deviceId,
          phraseId: slot.phraseId,
          style: slot.style,
          take: slot.take,
          seconds: this.seconds,
          askedById: viewer.userId,
        },
      });
    });
    try {
      await this.mqtt.send("cmd", device.deviceId, { op: "RECORD_SAMPLE", sampleId: take.id, seconds: take.seconds });
    } catch (error) {
      await this.fail(take, "BROKER_DOWN");
      throw error;
    }
    this.samples.tell(sessionId);
    return takeView(take, this.slackS);
  }

  /** A board that cannot record, or is busy with a picture, fails the take it was asked. */
  @OnEvent(BOARD_EVENT.event, { suppressErrors: false })
  async onEvent(message: BoardMessage<EventPayload>): Promise<void> {
    const { kind, code } = message.payload;
    if (kind !== "ERROR" || !code || !TAKE_ERRORS.has(code)) {
      return;
    }
    const asked = await this.db.boardTake.findFirst({ where: { deviceId: message.deviceId, state: "ASKED" }, orderBy: { askedAt: "desc" } });
    if (asked && takeView(asked, this.slackS, message.receivedAt).state === "ASKED") {
      await this.fail(asked, code);
    }
  }

  /** Make a board's SAMPLE record and its WAV a Sample of the take it names; a take that has its sample, or none that
   *  waits, keeps nothing. file is null when the record names no WAV or it was lost. */
  async keep(deviceId: string, payload: RecordPayload, file: Buffer | null): Promise<void> {
    const sampleId = payload.capture.sampleId;
    const take = sampleId
      ? await this.db.boardTake.findUnique({ where: { id: sampleId }, include: { session: { include: { speaker: true } } } })
      : null;
    if (!take || take.deviceId !== deviceId || take.state === "RECORDED") {
      this.log.log(`${deviceId} sample ${sampleId ?? "-"}: no take waits for it, not kept`);
      return;
    }
    const facts = file ? factsOf(file) : null;
    const refused = !file
      ? "SAMPLE_FAIL"
      : !facts
        ? "WAV_INVALID"
        : !(await this.registry.mayRecord(take.session.speakerId))
          ? "CONSENT_MISSING"
          : (await this.slotHeld(take.sessionId, take))
            ? "SLOT_TAKEN"
            : null;
    if (refused || !file || !facts) {
      await this.fail(take, refused ?? "WAV_INVALID");
      return;
    }
    const id = randomUUID();
    const objectKey = `${take.session.speaker.code}/${take.sessionId}/${id}.wav`;
    const made = await this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`board-take:${take.id}`}))`;
        const claimed = await tx.boardTake.updateMany({
          where: { id: take.id, state: { not: "RECORDED" } },
          data: { state: "RECORDED", reason: null, doneAt: new Date() },
        });
        if (claimed.count === 0) {
          return false;
        }
        await this.minio.store(SAMPLE_BUCKET, objectKey, file);
        await tx.sample.create({
          data: {
            id,
            source: "BOARD",
            sessionId: take.sessionId,
            deviceId,
            speakerId: take.session.speakerId,
            phraseId: take.phraseId,
            style: take.style,
            take: take.take,
            objectKey,
            sha256: createHash("sha256").update(file).digest("hex"),
            sizeBytes: file.length,
            durationMs: facts.durationMs,
            rateHz: facts.rateHz,
            channels: facts.channels,
          },
        });
        await tx.boardTake.update({ where: { id: take.id }, data: { sampleId: id } });
        return true;
      },
      { timeout: KEEP_TIMEOUT_MS },
    );
    if (made) {
      await this.samples.ask(id);
      this.samples.tell(take.sessionId);
    }
  }

  private async fail(take: BoardTake, reason: string): Promise<void> {
    await this.db.boardTake.updateMany({ where: { id: take.id, state: { not: "RECORDED" } }, data: { state: "FAILED", reason, doneAt: new Date() } });
    this.samples.tell(take.sessionId);
  }

  private async slotHeld(sessionId: string, slot: Slot): Promise<boolean> {
    const held = await this.db.sample.findFirst({
      where: { sessionId, phraseId: slot.phraseId, style: slot.style, take: slot.take },
      orderBy: { createdAt: "desc" },
      select: { status: true },
    });
    return held !== null && HOLDING.includes(held.status);
  }
}
