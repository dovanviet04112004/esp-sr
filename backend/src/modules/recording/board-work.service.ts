import { createHash, randomUUID } from "node:crypto";

import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import { Prisma, type BoardTake, type BoardWork, type SampleStyle, type Speaker } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { ENROL_PASSAGE_SECONDS } from "../../common/generated/enrol.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import type { RecordPayload } from "../../common/generated/record.js";
import type { RecorderAnswerPayload } from "../../common/generated/recorder_answer.js";
import type { RecorderAskPayload } from "../../common/generated/recorder_ask.js";
import type { SamplePlanPayload } from "../../common/generated/sample_plan.js";
import type { SampleResultPayload } from "../../common/generated/sample_result.js";
import { speakerRosterSchema } from "../../common/generated/speaker_roster.js";
import { SpeakerClient } from "../../common/speaker.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { DEVICE_HANDED_OVER } from "../devices/devices.feed.js";
import { featuresOf } from "../devices/features.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { itemKey, NoticeItemsService } from "../notifications/notice-items.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { SAMPLE_JUDGED, SamplesService } from "../samples/samples.service.js";
import {
  BOARD_PAGE_SCOPE,
  CONSENT_REVOKED,
  RegistryService,
  SAMPLE_BUCKET,
  SPEAKER_EDITED,
  VOICE_ERASED,
  type SignUp,
  type VoiceErased,
} from "../speakers/registry.service.js";
import { PEOPLE_CHANGED, SpeakersService } from "../speakers/speakers.service.js";
import { VoiceprintsService } from "../speakers/voiceprints.service.js";
import type {
  BoardRecordersView,
  GiveWorkDto,
  GivenBoardView,
  GiveWorkView,
  ListWorkDto,
  RecorderView,
  WorkDetailView,
  WorkPersonView,
  WorkView,
} from "./dto/recording.dto.js";
import { EnrolService } from "./enrol.service.js";
import { readAloud, slotKey, slotsOf, type Slot } from "./slots.js";
import { readWav, type WavFacts } from "./wav.js";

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
  sessions: { select: { id: true, phraseIds: true, nearIds: true, styles: true, takes: true } },
} as const;

type Planned = Slot & { again: boolean };
type Spec = Pick<BoardWork, "phraseIds" | "nearIds" | "styles" | "takes">;
type Part = { id: string } & Spec;
type Session = Part & { speakerId: string; purpose: "SAMPLES" | "ENROL"; lead: string | null };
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

/** A person's fields as the board's page sent them, or null when they break the rules (KEHOACH 10.7). */
function personFields(ask: RecorderAskPayload): SignUp | null {
  const name = cleaned(ask.name ?? "");
  const late = ask.birthYear !== undefined && ask.birthYear > new Date().getFullYear();
  if (name === "" || [...name].length > NAME_MAX || late || !ask.gender || !ask.region) {
    return null;
  }
  return { name, gender: ask.gender, region: ask.region, birthYear: ask.birthYear ?? null };
}

// Names match as people type them again: case and spaces aside, tone marks kept.
function folded(name: string): string {
  return cleaned(name).toLocaleLowerCase("vi");
}

/** Each slot of an enrolment as the board's page reads it: a COMMAND or a PASSAGE, and its place among those, from 1. */
function enrolParts(session: Session, phrases: Map<string, { kind: string }>): Map<string, { enrol: "COMMAND" | "PASSAGE"; part: number }> {
  const counted = { COMMAND: 0, PASSAGE: 0 };
  const out = new Map<string, { enrol: "COMMAND" | "PASSAGE"; part: number }>();
  for (const slot of slotsOf(session)) {
    const enrol = phrases.get(slot.phraseId)?.kind === "PASSAGE" ? "PASSAGE" : "COMMAND";
    counted[enrol] += 1;
    out.set(slotKey(slot), { enrol, part: counted[enrol] });
  }
  return out;
}

function samePerson(speakers: Speaker[], fields: SignUp): Speaker | null {
  const wanted = folded(fields.name);
  return speakers.find((one) => one.name !== null && folded(one.name) === wanted && one.gender === fields.gender && one.region === fields.region) ?? null;
}

/** Recording through boards (KEHOACH 10.7): staff give work to many boards at once, each owner keeps a board's people on its
 *  own page and they record there; the board gets the work as sample_plan, the samples come back as SAMPLE records, and
 *  each one's judgement goes down as sample_result. */
@Injectable()
export class BoardWorkService {
  private readonly log = new Logger(BoardWorkService.name);
  private readonly seconds: number;
  private readonly styles: SampleStyle[];
  private readonly takes: number;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly mqtt: MqttService,
    private readonly registry: RegistryService,
    private readonly speakers: SpeakersService,
    private readonly samples: SamplesService,
    private readonly notifications: NotificationsService,
    private readonly items: NoticeItemsService,
    private readonly audit: AuditService,
    private readonly enrol: EnrolService,
    private readonly voiceprints: VoiceprintsService,
    private readonly speaker: SpeakerClient,
    config: ConfigService<Env, true>,
  ) {
    this.seconds = Math.min(config.get("SAMPLE_MAX_SECONDS", { infer: true }), CONTRACT_MAX_SECONDS);
    this.styles = config.get("SAMPLE_STYLES", { infer: true }).split(",") as SampleStyle[];
    this.takes = config.get("SAMPLE_TAKES", { infer: true });
  }

  /** Give one piece of work to many boards: each board's last open work closes, its recorders with a valid consent get
   *  their part at once, and boards that are not in the registry or cannot record are left out. */
  async give(body: GiveWorkDto, viewer: Viewer): Promise<GiveWorkView> {
    if (body.deviceIds.length === 0 && !body.dryRun) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["deviceIds"] });
    }
    const phrases = await this.phrasesOf(body.phraseIds);
    if (phrases.length === 0 && !body.dryRun) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["phraseIds"] });
    }
    // Look-alikes ride along with their own wake word only: the wake learns to refuse them (KEHOACH 10.7).
    const wakeIds = phrases.filter((one) => one.kind === "WAKE").map((one) => one.id);
    const near =
      wakeIds.length > 0
        ? await this.db.phrase.findMany({ where: { active: true, kind: "WAKE_NEAR", wakeId: { in: wakeIds } }, orderBy: { text: "asc" } })
        : [];
    const devices = new Map(
      (
        await this.db.device.findMany({
          where: { deviceId: { in: body.deviceIds } },
          select: { deviceId: true, name: true, status: true, board: true, features: true, ownerId: true },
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
        !device || device.status !== "ACTIVE"
          ? "DEVICE_NOT_FOUND"
          : !featuresOf(device).includes("samples")
            ? "BOARD_NO_PAGE"
            : !device.ownerId
              ? "BOARD_NO_OWNER"
              : null;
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
    const spec: Spec = {
      phraseIds: phrases.map((one) => one.id),
      nearIds: near.map((one) => one.id),
      styles: body.styles ?? this.styles,
      takes: body.takes ?? this.takes,
    };
    const perPerson = slotsOf(spec).length;
    const view: GiveWorkView = {
      phrases: phrases.length,
      wake: wake.length,
      commands: commands.length,
      near: near.length,
      styles: spec.styles,
      takes: spec.takes,
      perPerson,
      perPersonSeconds: perPerson * SECONDS_PER_TAKE,
      boards,
      given: given.length,
      replaced: given.filter((one) => one.replaces).length,
      skipped: boards.length - given.length,
    };
    if (body.dryRun || given.length === 0) {
      return view;
    }
    for (const board of given) {
      const { workId, sessions, replaced } = await this.openWork(board.deviceId, spec, ready.get(board.deviceId) ?? [], viewer.userId);
      await this.publish(board.deviceId);
      sessions.forEach((id) => this.samples.tell(id));
      await this.expire(replaced);
      await this.items.open(
        "SAMPLE_REQUEST",
        { type: "WORK", id: workId, deviceId: board.deviceId },
        { facts: { phrases: view.phrases, styles: spec.styles.length, takes: spec.takes, perPerson } },
      );
    }
    this.samples.tell(null);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.WORK_GIVE,
      subject: AUDIT_SUBJECTS.WORK,
      subjectId: given.length === 1 ? (given[0]?.deviceId ?? "") : `${given.length} boards`,
      meta: { boards: given.map((one) => one.deviceId), replaced: view.replaced, phrases: view.phrases, near: view.near, styles: spec.styles, takes: spec.takes },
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
    await this.expire([id]);
    await this.publish(work.deviceId);
    this.samples.tell(null);
    const [view] = await this.workViews([await this.db.boardWork.findUniqueOrThrow({ where: { id }, include: WORK_HELD })]);
    return view;
  }

  /** A board's open work and the people recorded on it, with their consent, how far each one is, and whether the board and
   *  the server hold their voice; then the people who left the board (KEHOACH 10.7, 10.18). */
  async recorders(deviceId: string): Promise<BoardRecordersView> {
    const [rows, left, open, work, snapshot, model] = await Promise.all([
      this.db.deviceRecorder.findMany({
        where: { deviceId, removedAt: null, speaker: { erasedAt: null } },
        include: { speaker: { select: { id: true, code: true, name: true, gender: true, region: true } } },
        orderBy: [{ addedAt: "asc" }, { speakerId: "asc" }],
      }),
      this.db.deviceRecorder.findMany({
        where: { deviceId, removedAt: { not: null }, speaker: { erasedAt: null } },
        include: { speaker: { select: { id: true, code: true, name: true, gender: true, region: true } } },
        orderBy: [{ removedAt: "desc" }, { speakerId: "asc" }],
      }),
      this.db.recordingSession.findMany({
        where: { deviceId, source: "BOARD", purpose: "SAMPLES", closedAt: null },
        select: { id: true, speakerId: true, phraseIds: true, nearIds: true, styles: true, takes: true },
      }),
      this.db.boardWork.findFirst({ where: { deviceId, closedAt: null }, orderBy: { openedAt: "desc" }, include: WORK_HELD }),
      this.db.deviceSnapshot.findUnique({ where: { deviceId }, select: { roster: true } }),
      this.speaker.model(),
    ]);
    const roster = speakerRosterSchema.safeParse(snapshot?.roster);
    const printed = new Set(
      model
        ? (await this.db.voiceprint.findMany({ where: { model, speakerId: { in: rows.map((one) => one.speakerId) } }, select: { speakerId: true } })).map(
            (one) => one.speakerId,
          )
        : [],
    );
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
        chip: roster.success ? (roster.data.speakers.find((held) => held.id === one.speaker.code)?.enrolled ?? false) : null,
        voiceprint: printed.has(one.speakerId),
      });
    }
    return {
      work: work ? (await this.workViews([work]))[0] : null,
      people,
      left: left.map((one) => ({ speaker: one.speaker, addedAt: one.addedAt.toISOString(), removedAt: (one.removedAt ?? one.addedAt).toISOString() })),
    };
  }

  /** Answer a board whose owner added, edited or removed one of its people on the board's page (KEHOACH 10.7). */
  @OnEvent(BOARD_EVENT.recorder_ask)
  async onPeople(message: BoardMessage<RecorderAskPayload>): Promise<void> {
    // A kept copy is an old ask; the page asks again when somebody presses its button.
    if (message.retained) {
      return;
    }
    const answer = await this.people(message.deviceId, message.payload);
    try {
      await this.mqtt.send("recorder_answer", message.deviceId, answer);
    } catch (error) {
      this.log.warn(`${message.deviceId}: people answer not sent: ${(error as Error).message}`);
    }
  }

  /** Change one of a board's people as its owner asked on the board's page; only a board linked to an account has people. */
  async people(deviceId: string, ask: RecorderAskPayload): Promise<RecorderAnswerPayload> {
    const op = ask.op;
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { status: true, ownerId: true } });
    if (!device || device.status !== "ACTIVE" || !device.ownerId) {
      return { op, state: "NO_OWNER" };
    }
    const changed =
      op === "ADD"
        ? await this.addPerson(deviceId, device.ownerId, ask)
        : op === "EDIT"
          ? await this.editPerson(deviceId, ask)
          : op === "ENROL"
            ? await this.enrol.open(deviceId, ask.code, device.ownerId)
            : await this.removePerson(deviceId, ask);
    if (changed.speaker) {
      const audited = {
        ADD: { action: AUDIT_ACTIONS.SPEAKER_SIGN_UP, subject: AUDIT_SUBJECTS.SPEAKER, subjectId: changed.speaker.id },
        EDIT: { action: AUDIT_ACTIONS.SPEAKER_UPDATE, subject: AUDIT_SUBJECTS.SPEAKER, subjectId: changed.speaker.id },
        ENROL: { action: AUDIT_ACTIONS.SPEAKER_ENROL, subject: AUDIT_SUBJECTS.SPEAKER, subjectId: changed.speaker.id },
        REMOVE: { action: AUDIT_ACTIONS.DEVICE_RECORDERS, subject: AUDIT_SUBJECTS.DEVICE, subjectId: deviceId },
      }[op];
      const created = "created" in changed ? (changed.created ?? false) : false;
      await this.audit.record({ ...audited, meta: { code: changed.speaker.code, deviceId, op, created } });
      // A speaker is one person wherever they record: an edit reaches every board listing them.
      await (op === "EDIT" ? this.publishWhere({ speakerId: changed.speaker.id }) : op === "ENROL" ? this.publish(deviceId) : this.peopleChanged(deviceId));
      if (changed.sessionId) {
        this.samples.tell(changed.sessionId);
      }
    }
    return changed.answer;
  }

  /** A person added on the board: the same name, voice and region on this board's list or on another board of its owner is
   *  the same person; one the owner removed comes back as a new speaker who enrols again, linked to who they were, and
   *  anybody else is a new speaker with the consent they ticked (KEHOACH 10.7, 10.18). */
  private async addPerson(deviceId: string, ownerId: string, ask: RecorderAskPayload): Promise<Joined> {
    const fields = personFields(ask);
    if (!fields || ask.consent !== true) {
      return { answer: { op: "ADD", state: "REFUSED" } };
    }
    return this.db.$transaction(async (tx): Promise<Joined> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`board-work:${deviceId}`}))`;
      const listed = await tx.deviceRecorder.findMany({ where: { deviceId, removedAt: null, speaker: { erasedAt: null } }, select: { speaker: true } });
      const onBoard = samePerson(listed.map((one) => one.speaker), fields);
      if (!onBoard && listed.length >= PEOPLE_MAX) {
        return { answer: { op: "ADD", state: "FULL" } };
      }
      const owned = await tx.deviceRecorder.findMany({ where: { removedAt: null, device: { ownerId }, speaker: { erasedAt: null } }, select: { speaker: true } });
      const known = onBoard ?? samePerson(owned.map((one) => one.speaker), fields);
      const former = known
        ? null
        : samePerson(await tx.speaker.findMany({ where: { erasedAt: null, consents: { some: { scope: BOARD_PAGE_SCOPE, recordedById: ownerId } } } }), fields);
      const speaker = known ?? (await this.registry.signUp(tx, fields, ownerId, former ? (former.formerId ?? former.id) : null));
      if (known && !(await this.registry.mayRecord(known.id, tx))) {
        await this.registry.consentAgain(tx, known.id, ownerId);
      }
      if (!onBoard) {
        await tx.deviceRecorder.upsert({
          where: { deviceId_speakerId: { deviceId, speakerId: speaker.id } },
          update: { removedAt: null, addedAt: new Date(), addedById: ownerId },
          create: { deviceId, speakerId: speaker.id, addedById: ownerId },
        });
      }
      const sessionId = await this.partFor(tx, deviceId, speaker.id, ownerId, !onBoard);
      return { answer: { op: "ADD", state: "ADDED", code: speaker.code }, speaker, created: !known, sessionId };
    });
  }

  // A person put on a board with open work gets a part of it, or back the part their removal closed.
  private async partFor(tx: Prisma.TransactionClient, deviceId: string, speakerId: string, ownerId: string, back: boolean): Promise<string | undefined> {
    const work = await tx.boardWork.findFirst({ where: { deviceId, closedAt: null }, orderBy: { openedAt: "desc" } });
    if (!work) {
      return undefined;
    }
    const part = await tx.recordingSession.findFirst({ where: { workId: work.id, speakerId } });
    if (!part) {
      const made = await tx.recordingSession.create({
        data: {
          speakerId,
          source: "BOARD",
          deviceId,
          workId: work.id,
          phraseIds: work.phraseIds,
          nearIds: work.nearIds,
          styles: work.styles,
          takes: work.takes,
          openedById: ownerId,
        },
      });
      return made.id;
    }
    if (back && part.closedAt) {
      await tx.recordingSession.update({ where: { id: part.id }, data: { closedAt: null } });
      return part.id;
    }
    return undefined;
  }

  /** A person's name, voice, region or birth year changed on the board; the speaker is one person wherever they record. */
  private async editPerson(deviceId: string, ask: RecorderAskPayload): Promise<Joined> {
    const listed = ask.code ? await this.listed(deviceId, ask.code) : null;
    if (!listed) {
      return { answer: { op: "EDIT", state: "NOT_FOUND" } };
    }
    const fields = personFields(ask);
    if (!fields) {
      return { answer: { op: "EDIT", state: "REFUSED" } };
    }
    const speaker = await this.db.speaker.update({ where: { id: listed.id }, data: fields });
    return { answer: { op: "EDIT", state: "EDITED", code: speaker.code }, speaker };
  }

  /** A person off the board's list: their open part there closes; the board drops their chip voiceprint with the list it
   *  gets, and the server keeps them, their samples, consents and voiceprint, noting when they left (KEHOACH 10.18). */
  private async removePerson(deviceId: string, ask: RecorderAskPayload): Promise<Joined> {
    const listed = ask.code ? await this.listed(deviceId, ask.code) : null;
    if (!listed) {
      return { answer: { op: "REMOVE", state: "NOT_FOUND" } };
    }
    const now = new Date();
    await this.db.deviceRecorder.updateMany({ where: { deviceId, speakerId: listed.id, removedAt: null }, data: { removedAt: now } });
    await this.db.recordingSession.updateMany({ where: { deviceId, speakerId: listed.id, source: "BOARD", closedAt: null }, data: { closedAt: now } });
    return { answer: { op: "REMOVE", state: "REMOVED", code: listed.code }, speaker: listed };
  }

  /** The speaker code names, if they are one of the board's people. */
  private async listed(deviceId: string, code: string): Promise<Speaker | null> {
    const row = await this.db.deviceRecorder.findFirst({ where: { deviceId, removedAt: null, speaker: { code, erasedAt: null } }, select: { speaker: true } });
    return row?.speaker ?? null;
  }

  /** The board's people changed: its work and its voice check list go down again (KEHOACH 10.7, 10.6). */
  private async peopleChanged(deviceId: string): Promise<void> {
    await this.publish(deviceId);
    await this.speakers.sendPeople(deviceId);
  }

  /** Take a person off a board's list; their open work there closes, and the board gets its work again. */
  async removeRecorder(deviceId: string, speakerId: string, viewer: Viewer): Promise<void> {
    const now = new Date();
    const gone = await this.db.deviceRecorder.updateMany({ where: { deviceId, speakerId, removedAt: null }, data: { removedAt: now } });
    if (gone.count === 0) {
      throw new NotFoundException("RECORDER_NOT_FOUND");
    }
    await this.db.recordingSession.updateMany({ where: { deviceId, speakerId, source: "BOARD", closedAt: null }, data: { closedAt: now } });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DEVICE_RECORDERS,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
      meta: { removed: [speakerId] },
    });
    await this.peopleChanged(deviceId);
  }

  /** A board changed hands: its work, its recorders and their open parts leave with the last owner (KEHOACH 10.7). */
  @OnEvent(DEVICE_HANDED_OVER)
  async onHandedOver(deviceId: string): Promise<void> {
    const now = new Date();
    const open = await this.db.boardWork.findMany({ where: { deviceId, closedAt: null }, select: { id: true } });
    await this.db.boardWork.updateMany({ where: { deviceId, closedAt: null }, data: { closedAt: now } });
    await this.expire(open.map((one) => one.id));
    await this.db.recordingSession.updateMany({ where: { deviceId, source: "BOARD", closedAt: null }, data: { closedAt: now } });
    await this.db.deviceRecorder.updateMany({ where: { deviceId, removedAt: null }, data: { removedAt: now } });
    await this.publish(deviceId);
  }

  /** Send the board its work: its people who still may record, with or without work, and each open part's next open
   *  slots; a person enrolling their voice gets their enrolment's slots ahead of their part of the work (KEHOACH 10.7,
   *  10.18). */
  async publish(deviceId: string): Promise<void> {
    const work = await this.db.boardWork.findFirst({ where: { deviceId, closedAt: null }, orderBy: { openedAt: "desc" } });
    const listed = await this.db.deviceRecorder.findMany({
      where: { deviceId, removedAt: null, speaker: { erasedAt: null } },
      orderBy: [{ addedAt: "asc" }, { speakerId: "asc" }],
      include: { speaker: true },
    });
    const people: Speaker[] = [];
    for (const { speaker } of listed) {
      if (people.length < PEOPLE_MAX && (await this.registry.mayRecord(speaker.id))) {
        people.push(speaker);
      }
    }
    const open: Session[] = await this.db.recordingSession.findMany({
      where: { deviceId, source: "BOARD", closedAt: null, speakerId: { in: people.map((one) => one.id) } },
      orderBy: [{ openedAt: "asc" }, { id: "asc" }],
      select: { id: true, speakerId: true, purpose: true, phraseIds: true, nearIds: true, lead: true, styles: true, takes: true },
    });
    const parts: { person: number; session: Session }[] = [];
    let enrolling: number | null = null;
    for (const [person, speaker] of people.entries()) {
      const mine = open.filter((one) => one.speakerId === speaker.id);
      const enrolment = mine.find((one) => one.purpose === "ENROL");
      const part = mine.find((one) => one.purpose === "SAMPLES");
      if (enrolment && (await this.openSlots(enrolment, 1)).length > 0) {
        enrolling = person;
        parts.push({ person, session: enrolment });
      } else if (part) {
        parts.push({ person, session: part });
      }
    }
    const each = Math.min(ITEMS_PER_PERSON_MAX, Math.floor(ITEMS_MAX / Math.max(1, parts.length)));
    const phrases = new Map(
      (
        await this.db.phrase.findMany({
          where: { id: { in: parts.flatMap((one) => [...one.session.phraseIds, ...one.session.nearIds]) } },
          select: { id: true, text: true, kind: true },
        })
      ).map((one) => [one.id, one]),
    );
    const items: SamplePlanPayload["items"] = [];
    for (const { person, session } of parts) {
      const enrolled = session.purpose === "ENROL" ? enrolParts(session, phrases) : null;
      for (const slot of await this.openSlots(session, each)) {
        const at = enrolled?.get(slotKey(slot));
        const take = await this.planned(session.id, deviceId, slot, at?.enrol === "PASSAGE" ? ENROL_PASSAGE_SECONDS : this.seconds);
        const phrase = phrases.get(slot.phraseId);
        const text = phrase?.text ?? "";
        items.push({
          takeId: take.id,
          person,
          text: (session.lead && phrase?.kind === "COMMAND" ? readAloud(session.lead, text) : text).slice(0, TEXT_MAX),
          style: slot.style,
          take: slot.take,
          again: slot.again,
          ...(at ? { enrol: at.enrol, part: at.part, seconds: take.seconds } : {}),
        });
      }
    }
    const model = await this.speaker.model();
    const printed = new Set(
      model
        ? (await this.db.voiceprint.findMany({ where: { model, speakerId: { in: people.map((one) => one.id) } }, select: { speakerId: true } })).map(
            (one) => one.speakerId,
          )
        : [],
    );
    const { planVersion } = await this.db.device.update({
      where: { deviceId },
      data: { planVersion: { increment: 1 } },
      select: { planVersion: true },
    });
    const plan: SamplePlanPayload = {
      version: planVersion,
      seconds: this.seconds,
      ...(work
        ? { work: { phrases: work.phraseIds.length, styles: work.styles.length, takes: work.takes, ...(work.nearIds.length > 0 ? { near: work.nearIds.length } : {}) } }
        : {}),
      ...(enrolling !== null ? { enrol: { person: enrolling } } : {}),
      people: people.map((one) => ({
        code: one.code,
        name: (one.name ?? one.code).slice(0, NAME_MAX),
        ...(one.gender ? { gender: one.gender } : {}),
        ...(one.region ? { region: one.region } : {}),
        ...(one.birthYear !== null ? { birthYear: one.birthYear } : {}),
        voiceprint: printed.has(one.id),
      })),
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
    const session = await this.db.recordingSession.findUnique({ where: { id: take.sessionId }, select: { workId: true, purpose: true } });
    if (session?.workId) {
      await this.settleWork(session.workId, take.deviceId, take.sample.status === "REJECTED");
    }
    if (session?.purpose === "ENROL") {
      await this.voiceprints.whenEnrolled(take.sessionId);
    }
  }

  // The owner hears of a slot turned down, as the count of this work's slots waiting to be said again, and the work's
  // item closes once every part of it is full (KEHOACH 10.11).
  private async settleWork(workId: string, deviceId: string, rejected: boolean): Promise<void> {
    if (rejected) {
      const [{ count }] = await this.db.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM (
          SELECT DISTINCT ON (s."sessionId", s."phraseId", s."style", s."take") s."status"
            FROM "Sample" s JOIN "RecordingSession" r ON r."id" = s."sessionId"
           WHERE r."workId" = ${workId}
           ORDER BY s."sessionId", s."phraseId", s."style", s."take", s."createdAt" DESC
        ) newest WHERE newest."status" = 'REJECTED'`;
      if (count > 0) {
        await this.notifications.raise("SAMPLE_AGAIN", { type: "WORK", id: workId, deviceId }, { count });
      }
      return;
    }
    const parts = await this.db.recordingSession.findMany({ where: { workId }, select: { id: true, phraseIds: true, nearIds: true, styles: true, takes: true } });
    const progress = await this.progress(parts);
    const full = parts.length > 0 && parts.every((part) => {
      const shown = progress.get(part.id);
      return shown !== undefined && shown.total > 0 && shown.done >= shown.total;
    });
    if (full) {
      await this.items.close(itemKey("SAMPLE_REQUEST", workId), { state: "DONE", outcome: "COMPLETED" });
    }
  }

  // Work that closed without being finished: replaced, cancelled, or gone with the board's last owner.
  private async expire(workIds: string[]): Promise<void> {
    for (const workId of workIds) {
      await this.items.close(itemKey("SAMPLE_REQUEST", workId), { state: "EXPIRED" });
    }
  }

  /** A consent revoked takes its speaker off the work of every board holding them. */
  @OnEvent(CONSENT_REVOKED, { suppressErrors: false })
  async onRevoked(speakerId: string): Promise<void> {
    await this.publishWhere({ speakerId });
  }

  /** A speaker renamed or changed on the web: the boards listing them get their people again. */
  @OnEvent(SPEAKER_EDITED, { suppressErrors: false })
  async onEdited(speakerId: string): Promise<void> {
    await this.publishWhere({ speakerId });
  }

  /** The voice check list of an owned board changed from the web's Người nói card: its work goes down again. */
  @OnEvent(PEOPLE_CHANGED, { suppressErrors: false })
  async onPeopleEdited(deviceId: string): Promise<void> {
    await this.publish(deviceId);
  }

  /** An erased voice's sessions are closed; their boards get their work without them. Answers no dataset withdrawn. */
  @OnEvent(VOICE_ERASED, { suppressErrors: false })
  async onErased(erased: VoiceErased): Promise<number> {
    await this.publishWhere({ speaker: { code: erased.code } });
    return 0;
  }

  // Look-alikes are never named: they come with their wake word.
  private async phrasesOf(ids: string[]) {
    const rows = await this.db.phrase.findMany({ where: { id: { in: ids }, kind: { in: ["WAKE", "COMMAND"] } }, orderBy: [{ kind: "asc" }, { text: "asc" }] });
    if (rows.length !== ids.length) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["phraseIds"] });
    }
    return rows;
  }

  // Each board's recorders who may record today, in the order they joined it.
  private async readyRecorders(deviceIds: string[]): Promise<Map<string, string[]>> {
    const rows = await this.db.deviceRecorder.findMany({
      where: { deviceId: { in: deviceIds }, removedAt: null, speaker: { erasedAt: null } },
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
  private async openWork(deviceId: string, spec: Spec, speakerIds: string[], openedById: string): Promise<{ workId: string; sessions: string[]; replaced: string[] }> {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`board-work:${deviceId}`}))`;
      const now = new Date();
      const replaced = (await tx.boardWork.findMany({ where: { deviceId, closedAt: null }, select: { id: true } })).map((one) => one.id);
      await tx.boardWork.updateMany({ where: { deviceId, closedAt: null }, data: { closedAt: now, closedById: openedById } });
      await tx.recordingSession.updateMany({ where: { deviceId, source: "BOARD", purpose: "SAMPLES", closedAt: null }, data: { closedAt: now } });
      const work = await tx.boardWork.create({ data: { deviceId, ...spec, openedById } });
      const sessions: string[] = [];
      for (const speakerId of speakerIds) {
        const session = await tx.recordingSession.create({ data: { speakerId, source: "BOARD", deviceId, workId: work.id, ...spec, openedById } });
        sessions.push(session.id);
      }
      return { workId: work.id, sessions, replaced };
    });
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
    const held = new Set(filled.flatMap((one) => (one.style && one.phraseId ? [`${one.sessionId}|${slotKey({ phraseId: one.phraseId, style: one.style, take: one.take })}`] : [])));
    const shown = new Map<string, Progress>();
    for (const part of parts) {
      const slots = slotsOf(part);
      const open = slots.filter((slot) => !held.has(`${part.id}|${slotKey(slot)}`));
      const of = (status: string) => judged.find((one) => one.sessionId === part.id && one.status === status)?._count._all ?? 0;
      shown.set(part.id, {
        done: slots.length - open.length,
        total: slots.length,
        nextStyle: open[0]?.style ?? null,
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
        near: one.nearIds.length,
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

  // The boards a speaker is one of the people of, or has a part on; each gets its work and its voice check list again.
  private async publishWhere(where: { speakerId?: string; speaker?: { code: string } }): Promise<void> {
    const [listing, working] = await Promise.all([
      this.db.deviceRecorder.findMany({ where: { ...where, removedAt: null }, select: { deviceId: true } }),
      this.db.recordingSession.findMany({ where: { ...where, source: "BOARD", deviceId: { not: null } }, select: { deviceId: true }, distinct: ["deviceId"] }),
    ]);
    const boards = new Set([...listing.map((one) => one.deviceId), ...working.flatMap((one) => (one.deviceId ? [one.deviceId] : []))]);
    for (const deviceId of boards) {
      await this.peopleChanged(deviceId);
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

  // The next open slots of a session in its reading order; a slot whose newest sample was turned down is open again.
  private async openSlots(session: Part, most: number): Promise<Planned[]> {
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
    for (const slot of slotsOf(session)) {
      const status = newest.get(slotKey(slot));
      if (open.length < most && (!status || !HOLDING.includes(status))) {
        open.push({ ...slot, again: status === "REJECTED" });
      }
    }
    return open;
  }

  // The take a slot has in the work, kept across sends: a person may be recording it when the work goes down again.
  private async planned(sessionId: string, deviceId: string, slot: Slot, seconds: number): Promise<BoardTake> {
    const held = await this.db.boardTake.findFirst({
      where: { sessionId, phraseId: slot.phraseId, style: slot.style, take: slot.take, state: "PLANNED" },
      orderBy: { plannedAt: "desc" },
    });
    return held ?? this.db.boardTake.create({ data: { sessionId, deviceId, phraseId: slot.phraseId, style: slot.style, take: slot.take, seconds } });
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
