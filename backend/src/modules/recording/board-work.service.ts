import { createHash, randomUUID } from "node:crypto";

import { ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import type { BoardTake, PhraseKind, SampleStyle } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { RecordPayload } from "../../common/generated/record.js";
import type { SamplePlanPayload } from "../../common/generated/sample_plan.js";
import type { SampleResultPayload } from "../../common/generated/sample_result.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { SAMPLE_JUDGED, SamplesService } from "../samples/samples.service.js";
import { CONSENT_REVOKED, RegistryService, SAMPLE_BUCKET, VOICE_ERASED, type VoiceErased } from "../speakers/registry.service.js";
import type { AssignDto, AssignedPersonView, AssignView } from "./dto/recording.dto.js";
import { readWav, type WavFacts } from "./wav.js";

// sample_plan.schema.json's bounds: people, items in all, characters of a phrase and of a name.
const PEOPLE_MAX = 8;
const ITEMS_MAX = 48;
const ITEMS_PER_PERSON_MAX = 16;
const TEXT_MAX = 48;
const NAME_MAX = 32;
// device_cmd.schema.json's bound on a take, and sample_result's on the words heard.
const CONTRACT_MAX_SECONDS = 30;
const HEARD_MAX = 48;
// A slot holds once a sample is accepted, waits for a person, or is still being checked.
const HOLDING: readonly string[] = ["ACCEPTED", "REVIEW", "PENDING"];
// Storing a WAV of up to 30 s sits inside the transaction that claims the take.
const KEEP_TIMEOUT_MS = 30_000;

type Slot = { phraseId: string; style: SampleStyle; take: number };
type Planned = Slot & { again: boolean };

function factsOf(file: Buffer): WavFacts | null {
  try {
    return readWav(file);
  } catch {
    return null;
  }
}

/** Recording through boards, as face attendance assigns people to a kiosk (KEHOACH 10.7): staff give speakers work on a
 *  board, the board gets it as sample_plan and its people record on its own page; their samples come back as SAMPLE
 *  records, and each one's judgement goes down as sample_result. */
@Injectable()
export class BoardWorkService {
  private readonly log = new Logger(BoardWorkService.name);
  private readonly seconds: number;
  private readonly boards: Set<string>;
  private readonly styles: SampleStyle[];
  private readonly takes: number;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly mqtt: MqttService,
    private readonly registry: RegistryService,
    private readonly samples: SamplesService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.seconds = Math.min(config.get("SAMPLE_MAX_SECONDS", { infer: true }), CONTRACT_MAX_SECONDS);
    this.boards = new Set(config.get("RECORDING_BOARDS", { infer: true }).split(","));
    this.styles = config.get("SAMPLE_STYLES", { infer: true }).split(",") as SampleStyle[];
    this.takes = config.get("SAMPLE_TAKES", { infer: true });
  }

  /** Give speakers work on a board: those without a valid consent, or with work on it still open, are left out. */
  async assign(body: AssignDto, viewer: Viewer): Promise<AssignView> {
    const device = await this.db.device.findUnique({ where: { deviceId: body.deviceId } });
    if (!device || device.status !== "ACTIVE") {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (!device.board || !this.boards.has(device.board)) {
      throw new ConflictException("BOARD_NO_PAGE");
    }
    const kind: PhraseKind | undefined = body.phrases === "WAKE" || body.phrases === "COMMAND" ? body.phrases : undefined;
    const phrases = await this.db.phrase.findMany({
      where: { active: true, ...(kind ? { kind } : {}) },
      orderBy: [{ kind: "asc" }, { text: "asc" }],
    });
    if (phrases.length === 0) {
      throw new ConflictException("PHRASES_NONE");
    }
    const speakers = new Map((await this.db.speaker.findMany({ where: { id: { in: body.speakerIds } } })).map((one) => [one.id, one]));
    const busy = new Set(
      (
        await this.db.recordingSession.findMany({
          where: { deviceId: device.deviceId, source: "BOARD", closedAt: null },
          select: { speakerId: true },
        })
      ).map((one) => one.speakerId),
    );
    const people: AssignedPersonView[] = [];
    for (const speakerId of body.speakerIds) {
      const speaker = speakers.get(speakerId);
      const reason =
        !speaker || speaker.erasedAt
          ? "SPEAKER_NOT_FOUND"
          : !(await this.registry.mayRecord(speakerId))
            ? "CONSENT_MISSING"
            : busy.has(speakerId)
              ? "ALREADY_ON_BOARD"
              : null;
      people.push({ speakerId, code: speaker?.code ?? "", name: speaker?.name ?? null, reason, sessionId: null });
    }
    const assigned = people.filter((one) => one.reason === null);
    const skipped = people.filter((one) => one.reason !== null);
    const view = { deviceId: device.deviceId, phrases: phrases.length * this.styles.length * this.takes, assigned, skipped };
    if (body.dryRun || assigned.length === 0) {
      return view;
    }
    const phraseIds = phrases.map((one) => one.id);
    for (const one of assigned) {
      const session = await this.db.recordingSession.create({
        data: {
          speakerId: one.speakerId,
          source: "BOARD",
          deviceId: device.deviceId,
          phraseIds,
          styles: this.styles,
          takes: this.takes,
          openedById: viewer.userId,
        },
      });
      one.sessionId = session.id;
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.SESSION_ASSIGN,
      subject: AUDIT_SUBJECTS.SESSION,
      subjectId: device.deviceId,
      meta: { deviceId: device.deviceId, speakers: assigned.map((one) => one.code), phrases: phrases.length, skipped: skipped.length },
    });
    await this.publish(device.deviceId);
    if (device.ownerId) {
      await this.notifications.tell({
        userId: device.ownerId,
        kind: "SAMPLE_REQUEST",
        level: "TODO",
        ruleId: null,
        deviceId: device.deviceId,
        detail: { people: assigned.length, phrases: view.phrases },
      });
    }
    for (const one of assigned) {
      this.samples.tell(one.sessionId);
    }
    return view;
  }

  /** Send the board its work: its open sessions of people who still may record, each with the next open slots. */
  async publish(deviceId: string): Promise<void> {
    const open = await this.db.recordingSession.findMany({
      where: { deviceId, source: "BOARD", closedAt: null },
      orderBy: [{ openedAt: "asc" }, { id: "asc" }],
      include: { speaker: true },
    });
    const sessions = [];
    for (const session of open) {
      if (sessions.length < PEOPLE_MAX && !session.speaker.erasedAt && (await this.registry.mayRecord(session.speakerId))) {
        sessions.push(session);
      }
    }
    const each = Math.min(ITEMS_PER_PERSON_MAX, Math.floor(ITEMS_MAX / Math.max(1, sessions.length)));
    const texts = new Map(
      (await this.db.phrase.findMany({ where: { id: { in: sessions.flatMap((one) => one.phraseIds) } }, select: { id: true, text: true } })).map(
        (one) => [one.id, one.text],
      ),
    );
    const items: SamplePlanPayload["items"] = [];
    for (const [person, session] of sessions.entries()) {
      for (const slot of await this.openSlots(session, each)) {
        const take = await this.planned(session.id, deviceId, slot);
        items.push({
          takeId: take.id,
          person,
          text: (texts.get(slot.phraseId) ?? "").slice(0, TEXT_MAX),
          style: slot.style,
          take: slot.take,
          again: slot.again,
        });
      }
    }
    const { planVersion } = await this.db.device.update({
      where: { deviceId },
      data: { planVersion: { increment: 1 } },
      select: { planVersion: true },
    });
    const plan: SamplePlanPayload = {
      version: planVersion,
      seconds: this.seconds,
      people: sessions.map((one) => ({ code: one.speaker.code, name: (one.speaker.name ?? one.speaker.code).slice(0, NAME_MAX) })),
      items: items.filter((one) => one.text !== ""),
    };
    try {
      await this.mqtt.send("sample_plan", deviceId, plan);
    } catch (error) {
      this.log.warn(`${deviceId}: work ${planVersion} not sent: ${(error as Error).message}`);
    }
  }

  /** Make a board's SAMPLE record and its WAV a Sample of the slot its takeId names; whatever comes of it the board is
   *  told, and the work goes down again. file is null when the record names no WAV or it was lost. */
  async keep(deviceId: string, payload: RecordPayload, file: Buffer | null): Promise<void> {
    const sampleId = payload.capture.sampleId;
    const take = sampleId
      ? await this.db.boardTake.findUnique({ where: { id: sampleId }, include: { session: { include: { speaker: true } } } })
      : null;
    if (!take || take.deviceId !== deviceId || take.state === "RECORDED") {
      this.log.log(`${deviceId} sample ${sampleId ?? "-"}: no slot waits for it, not kept`);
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
      await this.publish(deviceId);
    }
  }

  /** A sample of a board was judged, by the check or by a person: the board's page hears it and the slot moves on. */
  @OnEvent(SAMPLE_JUDGED, { suppressErrors: false })
  async onJudged(sampleId: string): Promise<void> {
    const take = await this.db.boardTake.findUnique({
      where: { sampleId },
      include: { sample: { select: { status: true, reason: true, heard: true } } },
    });
    if (!take?.sample || take.sample.status === "PENDING") {
      return;
    }
    await this.tellBoard(take.deviceId, {
      takeId: take.id,
      verdict: take.sample.status,
      ...(take.sample.reason ? { reason: take.sample.reason } : {}),
      ...(take.sample.heard ? { heard: take.sample.heard.slice(0, HEARD_MAX) } : {}),
    });
    await this.publish(take.deviceId);
  }

  /** A consent revoked takes its speaker off the work of every board holding them. */
  @OnEvent(CONSENT_REVOKED, { suppressErrors: false })
  async onRevoked(speakerId: string): Promise<void> {
    await this.publishWhere({ speakerId });
  }

  /** An erased voice's sessions are closed; their boards get their work without them. Answers no dataset withdrawn. */
  @OnEvent(VOICE_ERASED, { suppressErrors: false })
  async onErased(erased: VoiceErased): Promise<number> {
    await this.publishWhere({ speaker: { code: erased.code } });
    return 0;
  }

  private async publishWhere(where: { speakerId?: string; speaker?: { code: string } }): Promise<void> {
    const boards = await this.db.recordingSession.findMany({
      where: { ...where, source: "BOARD", deviceId: { not: null } },
      select: { deviceId: true },
      distinct: ["deviceId"],
    });
    for (const one of boards) {
      if (one.deviceId) {
        await this.publish(one.deviceId);
      }
    }
  }

  private async fail(take: BoardTake, reason: string): Promise<void> {
    await this.db.boardTake.updateMany({ where: { id: take.id, state: { not: "RECORDED" } }, data: { state: "FAILED", reason, doneAt: new Date() } });
    await this.tellBoard(take.deviceId, { takeId: take.id, verdict: "FAILED", reason });
    this.samples.tell(take.sessionId);
  }

  private async tellBoard(deviceId: string, result: SampleResultPayload): Promise<void> {
    try {
      await this.mqtt.send("sample_result", deviceId, result);
    } catch (error) {
      this.log.warn(`${deviceId}: result of ${result.takeId} not sent: ${(error as Error).message}`);
    }
  }

  // The next open slots of a session in its order: phrase, then style, then take; a slot whose newest sample was turned
  // down is open again.
  private async openSlots(session: { id: string; phraseIds: string[]; styles: SampleStyle[]; takes: number }, most: number): Promise<Planned[]> {
    const samples = await this.db.sample.findMany({
      where: { sessionId: session.id },
      orderBy: { createdAt: "desc" },
      select: { phraseId: true, style: true, take: true, status: true },
    });
    const newest = new Map<string, string>();
    for (const one of samples) {
      const key = `${one.phraseId}|${one.style}|${one.take}`;
      if (!newest.has(key)) {
        newest.set(key, one.status);
      }
    }
    const open: Planned[] = [];
    for (const phraseId of session.phraseIds) {
      for (const style of session.styles) {
        for (let take = 1; take <= session.takes && open.length < most; take++) {
          const status = newest.get(`${phraseId}|${style}|${take}`);
          if (!status || !HOLDING.includes(status)) {
            open.push({ phraseId, style, take, again: status === "REJECTED" });
          }
        }
      }
    }
    return open;
  }

  // The take a slot has in the work, kept across sends: a person may be recording it when the work goes down again.
  private async planned(sessionId: string, deviceId: string, slot: Slot): Promise<BoardTake> {
    const held = await this.db.boardTake.findFirst({
      where: { sessionId, phraseId: slot.phraseId, style: slot.style, take: slot.take, state: "PLANNED" },
      orderBy: { plannedAt: "desc" },
    });
    return (
      held ??
      this.db.boardTake.create({ data: { sessionId, deviceId, phraseId: slot.phraseId, style: slot.style, take: slot.take, seconds: this.seconds } })
    );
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
