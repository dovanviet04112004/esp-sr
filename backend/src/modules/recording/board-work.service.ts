import { createHash, randomUUID } from "node:crypto";

import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import { Prisma, type BoardTake, type BoardWork, type PhraseKind, type SampleStyle, type Speaker } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import type { RecordPayload } from "../../common/generated/record.js";
import type { RecorderAnswerPayload } from "../../common/generated/recorder_answer.js";
import type { RecorderAskPayload } from "../../common/generated/recorder_ask.js";
import type { SamplePlanPayload } from "../../common/generated/sample_plan.js";
import type { SampleResultPayload } from "../../common/generated/sample_result.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { DEVICE_HANDED_OVER } from "../devices/devices.feed.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { SAMPLE_JUDGED, SamplesService } from "../samples/samples.service.js";
import { CONSENT_REVOKED, RegistryService, SAMPLE_BUCKET, VOICE_ERASED, type VoiceErased } from "../speakers/registry.service.js";
import type {
  BoardRecordersView,
  GiveWorkDto,
  GivenBoardView,
  GiveWorkView,
  ListWorkDto,
  RecorderView,
  WorkDetailView,
  WorkPersonView,
  WorkPhrases,
  WorkView,
} from "./dto/recording.dto.js";
import { readWav, type WavFacts } from "./wav.js";

const EXAMPLES = 3;
// A take with its pause around it, for the minutes Giao thu says a person spends.
const SECONDS_PER_TAKE = 10;
// sample_plan.schema.json's bounds: people, items in all, items each, characters of a phrase and of a name.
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
const WORK_HELD = {
  device: { select: { deviceId: true, name: true, online: true } },
  openedBy: { select: { name: true } },
  sessions: { select: { id: true, phraseIds: true, styles: true, takes: true } },
} as const;

type Slot = { phraseId: string; style: SampleStyle; take: number };
type Planned = Slot & { again: boolean };
type Spec = Pick<BoardWork, "phraseIds" | "styles" | "takes">;
type Part = { id: string } & Spec;
type Verdicts = { accepted: number; rejected: number; review: number; checking: number };
type Progress = { done: number; total: number; nextStyle: SampleStyle | null; verdicts: Verdicts };
const NO_PROGRESS: Progress = { done: 0, total: 0, nextStyle: null, verdicts: { accepted: 0, rejected: 0, review: 0, checking: 0 } };
type HeldWork = Prisma.BoardWorkGetPayload<{ include: typeof WORK_HELD }>;
type Joined = { answer: RecorderAnswerPayload; speaker?: Speaker; created?: boolean; sessionId?: string };

function factsOf(file: Buffer): WavFacts | null {
  try {
    return readWav(file);
  } catch {
    return null;
  }
}

function cleaned(name: string): string {
  return name.normalize("NFC").trim().replace(/\s+/g, " ");
}

// Names match as people type them again: case and spaces aside, tone marks kept.
function folded(name: string): string {
  return cleaned(name).toLocaleLowerCase("vi");
}

/** Recording through boards (KEHOACH 10.7): staff give work to many boards at once, people sign themselves up on a board's
 *  own page and record there; the board gets the work as sample_plan, the samples come back as SAMPLE records, and each
 *  one's judgement goes down as sample_result. */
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

  /** Give one piece of work to many boards: each board's last open work closes, its recorders with a valid consent get
   *  their part at once, and boards that are not in the registry or cannot record are left out. */
  async give(body: GiveWorkDto, viewer: Viewer): Promise<GiveWorkView> {
    if (body.deviceIds.length === 0 && !body.dryRun) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["deviceIds"] });
    }
    const phrases = await this.phrasesOf(body.phrases ?? "ALL");
    if (phrases.length === 0) {
      throw new ConflictException("PHRASES_NONE");
    }
    const devices = new Map(
      (
        await this.db.device.findMany({
          where: { deviceId: { in: body.deviceIds } },
          select: { deviceId: true, name: true, status: true, board: true, ownerId: true },
        })
      ).map((one) => [one.deviceId, one]),
    );
    const busy = new Set(
      (await this.db.boardWork.findMany({ where: { deviceId: { in: body.deviceIds }, closedAt: null }, select: { deviceId: true } })).map(
        (one) => one.deviceId,
      ),
    );
    const ready = await this.readyRecorders(body.deviceIds);
    const boards: GivenBoardView[] = body.deviceIds.map((deviceId) => {
      const device = devices.get(deviceId);
      const reason =
        !device || device.status !== "ACTIVE" ? "DEVICE_NOT_FOUND" : !device.board || !this.boards.has(device.board) ? "BOARD_NO_PAGE" : null;
      return {
        deviceId,
        name: device?.name ?? null,
        reason,
        replaces: reason === null && busy.has(deviceId),
        people: reason === null ? (ready.get(deviceId)?.length ?? 0) : 0,
      };
    });
    const given = boards.filter((one) => one.reason === null);
    const wake = phrases.filter((one) => one.kind === "WAKE");
    const commands = phrases.filter((one) => one.kind === "COMMAND");
    const spec: Spec = { phraseIds: phrases.map((one) => one.id), styles: body.styles ?? this.styles, takes: body.takes ?? this.takes };
    const perPerson = phrases.length * spec.styles.length * spec.takes;
    const view: GiveWorkView = {
      phrases: phrases.length,
      wake: wake.length,
      commands: commands.length,
      styles: spec.styles,
      takes: spec.takes,
      perPerson,
      perPersonSeconds: perPerson * SECONDS_PER_TAKE,
      examples: { wake: wake.slice(0, EXAMPLES).map((one) => one.text), commands: commands.slice(0, EXAMPLES).map((one) => one.text) },
      boards,
      given: given.length,
      replaced: given.filter((one) => one.replaces).length,
      skipped: boards.length - given.length,
    };
    if (body.dryRun || given.length === 0) {
      return view;
    }
    for (const board of given) {
      const sessions = await this.openWork(board.deviceId, spec, ready.get(board.deviceId) ?? [], viewer.userId);
      await this.publish(board.deviceId);
      sessions.forEach((id) => this.samples.tell(id));
      const ownerId = devices.get(board.deviceId)?.ownerId;
      if (ownerId) {
        await this.notifications.tell({
          userId: ownerId,
          kind: "SAMPLE_REQUEST",
          level: "TODO",
          ruleId: null,
          deviceId: board.deviceId,
          detail: { phrases: view.phrases, styles: spec.styles.length, takes: spec.takes, perPerson },
        });
      }
    }
    this.samples.tell(null);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.WORK_GIVE,
      subject: AUDIT_SUBJECTS.WORK,
      subjectId: given.length === 1 ? (given[0]?.deviceId ?? "") : `${given.length} boards`,
      meta: { boards: given.map((one) => one.deviceId), replaced: view.replaced, phrases: view.phrases, styles: spec.styles, takes: spec.takes },
    });
    return view;
  }

  /** The work given to boards, newest first: open or closed, of one board or of all. */
  async works(query: ListWorkDto): Promise<Page<WorkView>> {
    const term = query.search?.trim();
    const matched = term ? await this.matchingWorks(term) : null;
    const where: Prisma.BoardWorkWhereInput = {
      ...(matched ? { id: { in: matched } } : {}),
      ...(query.open === undefined ? {} : { closedAt: query.open ? null : { not: null } }),
      ...(query.deviceId ? { deviceId: query.deviceId } : {}),
      ...(query.deviceIds ? { deviceId: { in: query.deviceIds } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.boardWork.findMany({ where, orderBy: [{ openedAt: "desc" }, { id: "desc" }], skip: query.skip, take: query.take, include: WORK_HELD }),
      this.db.boardWork.count({ where }),
    ]);
    return { rows: await this.workViews(rows), total };
  }

  private async matchingWorks(term: string): Promise<string[]> {
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT w."id" FROM "BoardWork" w JOIN "Device" d ON d."deviceId" = w."deviceId"
       WHERE ${foldedHas(Prisma.sql`coalesce(d."name", '')`, term)} OR ${codeHas(Prisma.sql`w."deviceId"`, term)}
          OR EXISTS (SELECT 1 FROM "RecordingSession" s JOIN "Speaker" p ON p."id" = s."speakerId"
                      WHERE s."workId" = w."id" AND (${foldedHas(Prisma.sql`coalesce(p."name", '')`, term)} OR ${codeHas(Prisma.sql`p."code"`, term)}))`;
    return rows.map((one) => one.id);
  }

  /** One work with everyone who signed up for it, their consent and how far each one is. */
  async work(id: string): Promise<WorkDetailView> {
    const held = await this.db.boardWork.findUnique({ where: { id }, include: WORK_HELD });
    if (!held) {
      throw new NotFoundException("WORK_NOT_FOUND");
    }
    const [view] = await this.workViews([held]);
    const sessions = await this.db.recordingSession.findMany({
      where: { workId: id },
      orderBy: [{ openedAt: "asc" }, { id: "asc" }],
      include: { speaker: { select: { id: true, code: true, name: true, gender: true, region: true } } },
    });
    const progress = await this.progress(sessions);
    const recorders: WorkPersonView[] = [];
    for (const session of sessions) {
      const shown = progress.get(session.id) ?? NO_PROGRESS;
      recorders.push({
        speaker: session.speaker,
        consent: (await this.registry.mayRecord(session.speakerId)) ? "VALID" : "MISSING",
        sessionId: session.id,
        ...shown,
        open: session.closedAt === null,
      });
    }
    return { ...view, recorders };
  }

  /** Close a board's work: every open part of it closes too, samples kept stay, and the board hears it has no work. */
  async closeWork(id: string, viewer: Viewer): Promise<WorkView> {
    const work = await this.db.boardWork.findUnique({ where: { id } });
    if (!work) {
      throw new NotFoundException("WORK_NOT_FOUND");
    }
    if (work.closedAt) {
      throw new ConflictException("WORK_CLOSED");
    }
    const now = new Date();
    await this.db.$transaction([
      this.db.boardWork.update({ where: { id }, data: { closedAt: now, closedById: viewer.userId } }),
      this.db.recordingSession.updateMany({ where: { workId: id, closedAt: null }, data: { closedAt: now } }),
    ]);
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.WORK_CLOSE, subject: AUDIT_SUBJECTS.WORK, subjectId: id, meta: { deviceId: work.deviceId } });
    await this.publish(work.deviceId);
    this.samples.tell(null);
    const [view] = await this.workViews([await this.db.boardWork.findUniqueOrThrow({ where: { id }, include: WORK_HELD })]);
    return view;
  }

  /** A board's open work and the people recorded on it, with their consent and how far each one is (KEHOACH 10.7). */
  async recorders(deviceId: string): Promise<BoardRecordersView> {
    const [rows, open, work] = await Promise.all([
      this.db.deviceRecorder.findMany({
        where: { deviceId, speaker: { erasedAt: null } },
        include: { speaker: { select: { id: true, code: true, name: true, gender: true, region: true } } },
        orderBy: [{ addedAt: "asc" }, { speakerId: "asc" }],
      }),
      this.db.recordingSession.findMany({
        where: { deviceId, source: "BOARD", closedAt: null },
        select: { id: true, speakerId: true, phraseIds: true, styles: true, takes: true },
      }),
      this.db.boardWork.findFirst({ where: { deviceId, closedAt: null }, orderBy: { openedAt: "desc" }, include: WORK_HELD }),
    ]);
    const progress = await this.progress(open);
    const people: RecorderView[] = [];
    for (const one of rows) {
      const session = open.find((part) => part.speakerId === one.speakerId);
      const { verdicts: _, ...shown } = (session && progress.get(session.id)) ?? NO_PROGRESS;
      people.push({
        speaker: one.speaker,
        consent: (await this.registry.mayRecord(one.speakerId)) ? "VALID" : "MISSING",
        sessionId: session?.id ?? null,
        ...shown,
        addedAt: one.addedAt.toISOString(),
      });
    }
    return { work: work ? (await this.workViews([work]))[0] : null, people };
  }

  /** Answer a board whose page signed somebody up to record its work (KEHOACH 10.7). */
  @OnEvent(BOARD_EVENT.recorder_ask)
  async onSignUp(message: BoardMessage<RecorderAskPayload>): Promise<void> {
    // A kept copy is an old ask; the page asks again when somebody presses its button.
    if (message.retained) {
      return;
    }
    const answer = await this.signUp(message.deviceId, message.payload);
    try {
      await this.mqtt.send("recorder_answer", message.deviceId, answer);
    } catch (error) {
      this.log.warn(`${message.deviceId}: sign-up answer not sent: ${(error as Error).message}`);
    }
  }

  /** Put somebody signing up on a board's page on the board's work: the same name, voice and region on the same board is
   *  the same person; anybody else becomes a new speaker with the consent they ticked. */
  async signUp(deviceId: string, ask: RecorderAskPayload): Promise<RecorderAnswerPayload> {
    const name = cleaned(ask.name);
    const late = ask.birthYear !== undefined && ask.birthYear > new Date().getFullYear();
    if (!ask.consent || name === "" || [...name].length > NAME_MAX || late) {
      return { state: "REFUSED" };
    }
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { status: true, board: true } });
    if (!device || device.status !== "ACTIVE" || !device.board || !this.boards.has(device.board)) {
      return { state: "NO_WORK" };
    }
    const joined = await this.db.$transaction(async (tx): Promise<Joined> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`board-work:${deviceId}`}))`;
      const work = await tx.boardWork.findFirst({ where: { deviceId, closedAt: null }, orderBy: { openedAt: "desc" } });
      if (!work) {
        return { answer: { state: "NO_WORK" } };
      }
      const same = await this.sameRecorder(tx, deviceId, name, ask);
      const part = same ? await tx.recordingSession.findFirst({ where: { workId: work.id, speakerId: same.id }, orderBy: { openedAt: "desc" } }) : null;
      if (same && part?.closedAt) {
        return { answer: { state: "DONE", code: same.code } };
      }
      if (!part && (await tx.recordingSession.count({ where: { workId: work.id, closedAt: null } })) >= PEOPLE_MAX) {
        return { answer: { state: "FULL" } };
      }
      const speaker = same ?? (await this.registry.signUp(tx, { name, gender: ask.gender, region: ask.region, birthYear: ask.birthYear ?? null }));
      if (same && !(await this.registry.mayRecord(same.id, tx))) {
        await this.registry.consentAgain(tx, same.id);
      }
      await tx.deviceRecorder.createMany({ data: [{ deviceId, speakerId: speaker.id }], skipDuplicates: true });
      const session =
        part ??
        (await tx.recordingSession.create({
          data: { speakerId: speaker.id, source: "BOARD", deviceId, workId: work.id, phraseIds: work.phraseIds, styles: work.styles, takes: work.takes },
        }));
      return { answer: { state: "ADDED", code: speaker.code }, speaker, created: !same, sessionId: session.id };
    });
    if (joined.speaker && joined.sessionId) {
      await this.audit.record({
        action: AUDIT_ACTIONS.SPEAKER_SIGN_UP,
        subject: AUDIT_SUBJECTS.SPEAKER,
        subjectId: joined.speaker.id,
        meta: { code: joined.speaker.code, deviceId, created: joined.created ?? false },
      });
      await this.publish(deviceId);
      this.samples.tell(joined.sessionId);
    }
    return joined.answer;
  }

  /** Take a person off a board's list; their open work there closes, and the board gets its work again. */
  async removeRecorder(deviceId: string, speakerId: string, viewer: Viewer): Promise<void> {
    const gone = await this.db.deviceRecorder.deleteMany({ where: { deviceId, speakerId } });
    if (gone.count === 0) {
      throw new NotFoundException("RECORDER_NOT_FOUND");
    }
    await this.db.recordingSession.updateMany({ where: { deviceId, speakerId, source: "BOARD", closedAt: null }, data: { closedAt: new Date() } });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DEVICE_RECORDERS,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
      meta: { removed: [speakerId] },
    });
    await this.publish(deviceId);
  }

  /** A board changed hands: its work, its recorders and their open parts leave with the last owner (KEHOACH 10.7). */
  @OnEvent(DEVICE_HANDED_OVER)
  async onHandedOver(deviceId: string): Promise<void> {
    const now = new Date();
    await this.db.boardWork.updateMany({ where: { deviceId, closedAt: null }, data: { closedAt: now } });
    await this.db.recordingSession.updateMany({ where: { deviceId, source: "BOARD", closedAt: null }, data: { closedAt: now } });
    await this.db.deviceRecorder.deleteMany({ where: { deviceId } });
    await this.publish(deviceId);
  }

  /** Send the board its work: what each person records, and the open parts of people who still may record, each with
   *  its next open slots. */
  async publish(deviceId: string): Promise<void> {
    const work = await this.db.boardWork.findFirst({ where: { deviceId, closedAt: null }, orderBy: { openedAt: "desc" } });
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
      ...(work ? { work: { phrases: work.phraseIds.length, styles: work.styles.length, takes: work.takes } } : {}),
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

  private async phrasesOf(pick: WorkPhrases) {
    const kind: PhraseKind | undefined = pick === "WAKE" || pick === "COMMAND" ? pick : undefined;
    return this.db.phrase.findMany({ where: { active: true, ...(kind ? { kind } : {}) }, orderBy: [{ kind: "asc" }, { text: "asc" }] });
  }

  // Each board's recorders who may record today, in the order they joined it.
  private async readyRecorders(deviceIds: string[]): Promise<Map<string, string[]>> {
    const rows = await this.db.deviceRecorder.findMany({
      where: { deviceId: { in: deviceIds }, speaker: { erasedAt: null } },
      orderBy: [{ addedAt: "asc" }, { speakerId: "asc" }],
      select: { deviceId: true, speakerId: true },
    });
    const purposes = await this.registry.purposesOf([...new Set(rows.map((one) => one.speakerId))]);
    const ready = new Map<string, string[]>();
    for (const row of rows) {
      const held = purposes.get(row.speakerId);
      if (held?.has("TRAINING") || held?.has("EVALUATION")) {
        ready.set(row.deviceId, [...(ready.get(row.deviceId) ?? []), row.speakerId]);
      }
    }
    return ready;
  }

  // A board's new work closes its last one and every open part on it, then opens a part for each ready recorder.
  private async openWork(deviceId: string, spec: Spec, speakerIds: string[], openedById: string): Promise<string[]> {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`board-work:${deviceId}`}))`;
      const now = new Date();
      await tx.boardWork.updateMany({ where: { deviceId, closedAt: null }, data: { closedAt: now, closedById: openedById } });
      await tx.recordingSession.updateMany({ where: { deviceId, source: "BOARD", closedAt: null }, data: { closedAt: now } });
      const work = await tx.boardWork.create({ data: { deviceId, ...spec, openedById } });
      const sessions: string[] = [];
      for (const speakerId of speakerIds) {
        const session = await tx.recordingSession.create({ data: { speakerId, source: "BOARD", deviceId, workId: work.id, ...spec, openedById } });
        sessions.push(session.id);
      }
      return sessions;
    });
  }

  private async sameRecorder(tx: Prisma.TransactionClient, deviceId: string, name: string, ask: RecorderAskPayload): Promise<Speaker | null> {
    const listed = await tx.deviceRecorder.findMany({ where: { deviceId, speaker: { erasedAt: null } }, select: { speaker: true } });
    const wanted = folded(name);
    const same = listed.find(
      ({ speaker }) => speaker.name !== null && folded(speaker.name) === wanted && speaker.gender === ask.gender && speaker.region === ask.region,
    );
    return same?.speaker ?? null;
  }

  // Each part's slots holding a kept sample, the style its reader is at, and its samples by verdict (KEHOACH 10.7, 10.8).
  private async progress(parts: Part[]): Promise<Map<string, Progress>> {
    const ids = parts.map((one) => one.id);
    const [filled, judged] = await Promise.all([
      this.db.sample.findMany({
        where: { sessionId: { in: ids }, status: { in: ["ACCEPTED", "REVIEW"] } },
        select: { sessionId: true, phraseId: true, style: true, take: true },
        distinct: ["sessionId", "phraseId", "style", "take"],
      }),
      this.db.sample.groupBy({ by: ["sessionId", "status"], where: { sessionId: { in: ids } }, _count: { _all: true } }),
    ]);
    const styled = new Map<string, Map<SampleStyle | null, number>>();
    for (const one of filled) {
      const mine = styled.get(one.sessionId ?? "") ?? new Map<SampleStyle | null, number>();
      mine.set(one.style, (mine.get(one.style) ?? 0) + 1);
      styled.set(one.sessionId ?? "", mine);
    }
    const shown = new Map<string, Progress>();
    for (const part of parts) {
      const mine = styled.get(part.id) ?? new Map<SampleStyle | null, number>();
      const perStyle = part.phraseIds.length * part.takes;
      const of = (status: string) => judged.find((one) => one.sessionId === part.id && one.status === status)?._count._all ?? 0;
      shown.set(part.id, {
        done: [...mine.values()].reduce((sum, one) => sum + one, 0),
        total: perStyle * part.styles.length,
        nextStyle: part.styles.find((style) => (mine.get(style) ?? 0) < perStyle) ?? null,
        verdicts: { accepted: of("ACCEPTED"), rejected: of("REJECTED"), review: of("REVIEW"), checking: of("PENDING") },
      });
    }
    return shown;
  }

  private async workViews(rows: HeldWork[]): Promise<WorkView[]> {
    const progress = await this.progress(rows.flatMap((one) => one.sessions));
    return rows.map((one) => {
      const parts = one.sessions.map((session) => progress.get(session.id) ?? NO_PROGRESS);
      return {
        id: one.id,
        device: one.device,
        phrases: one.phraseIds.length,
        styles: one.styles,
        takes: one.takes,
        people: one.sessions.length,
        done: parts.reduce((sum, part) => sum + part.done, 0),
        total: parts.reduce((sum, part) => sum + part.total, 0),
        verdicts: {
          accepted: parts.reduce((sum, part) => sum + part.verdicts.accepted, 0),
          rejected: parts.reduce((sum, part) => sum + part.verdicts.rejected, 0),
          review: parts.reduce((sum, part) => sum + part.verdicts.review, 0),
          checking: parts.reduce((sum, part) => sum + part.verdicts.checking, 0),
        },
        openedAt: one.openedAt.toISOString(),
        openedBy: one.openedBy?.name ?? null,
        closedAt: one.closedAt?.toISOString() ?? null,
      };
    });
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
    // A style at a time across every phrase, so a person moves only when the style changes (KEHOACH 10.7).
    for (const style of session.styles) {
      for (const phraseId of session.phraseIds) {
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
