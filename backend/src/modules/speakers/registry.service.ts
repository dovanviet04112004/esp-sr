import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma, type Consent, type ConsentPurpose, type Speaker, type SpeakerGender, type SpeakerRegion } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { SpeakerClient } from "../../common/speaker.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import {
  CONSENT_STATES,
  type ConsentDto,
  type ConsentState,
  type ConsentView,
  type CreateSpeakerDto,
  type ErasedSpeakerView,
  type ListSpeakersDto,
  type SpeakerCountsView,
  type SpeakerRowView,
  type SpeakerView,
  type UpdateSpeakerDto,
} from "./dto/registry.dto.js";

/** The bucket samples live in, each under its speaker's code (KEHOACH 1.4, 10.5). */
export const SAMPLE_BUCKET = "samples";
/** Told once a voice is erased, awaited: each handler answers how many datasets holding it it withdrew (KEHOACH 10.9). */
export const VOICE_ERASED = "speaker.voice_erased";
/** Told with the speaker's id once one of their consents is revoked, for the work boards hold of them (KEHOACH 10.7). */
export const CONSENT_REVOKED = "speaker.consent_revoked";
/** Told with the speaker's id once their name, voice, region or birth year changed, for the boards listing them. */
export const SPEAKER_EDITED = "speaker.edited";
export interface VoiceErased {
  code: string;
}
/** The scope of a consent ticked on a board's own page; the web and the page show the one sentence it stands for (KEHOACH 10.7). */
export const BOARD_PAGE_SCOPE = "BOARD_PAGE";
/** One of a board's people as its owner keeps them on the board's page. */
export interface SignUp {
  name: string;
  gender: SpeakerGender;
  region: SpeakerRegion;
  birthYear: number | null;
}
const CODE_DIGITS = 3;
// A board's people are its voice check list too, so their consent names telling speakers apart (KEHOACH 10.6, 10.7).
const BOARD_PURPOSES: ConsentPurpose[] = ["TRAINING", "EVALUATION", "SPEAKER_ID"];
const ISO_DAY_CHARS = 10;

type Held = Consent & { recordedBy: { name: string } | null };

/** The day in the web's time zone, as consents are dated. */
function today(zone: string, at = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

function dayOf(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, ISO_DAY_CHARS) : null;
}

/** Whether a consent holds on day: signed by then, not past its end, not revoked. */
function holds(consent: Consent, day: string): boolean {
  const ends = dayOf(consent.expiresOn);
  return !consent.revokedAt && (dayOf(consent.signedOn) ?? "") <= day && (ends === null || ends >= day);
}

/** A consent lets its speaker record when it holds and is for learning or testing. */
function stateOf(consent: Consent, day: string): ConsentState {
  if (consent.revokedAt) {
    return "REVOKED";
  }
  const recordable = consent.purposes.some((one) => one === "TRAINING" || one === "EVALUATION");
  return holds(consent, day) && recordable ? "VALID" : "EXPIRED";
}

// Of a speaker's consents, the best one says where they stand: one valid one is enough.
function bestOf(states: ConsentState[]): ConsentState {
  return CONSENT_STATES.find((state) => states.includes(state)) ?? "NONE";
}

/** The speakers who read samples and their consents (KEHOACH 1.4, 10.5): no valid consent, no recording. */
@Injectable()
export class RegistryService {
  private readonly zone: string;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly audit: AuditService,
    private readonly bus: EventEmitter2,
    private readonly speakerClient: SpeakerClient,
    config: ConfigService<Env, true>,
  ) {
    this.zone = config.get("APP_TIMEZONE", { infer: true });
  }

  async list(query: ListSpeakersDto): Promise<Page<SpeakerRowView>> {
    const term = query.search?.trim();
    const named = term ? await this.named(term) : null;
    const states = query.consent ? await this.states() : null;
    const inState = states ? [...states].filter(([, state]) => state === query.consent).map(([id]) => id) : null;
    const ids = named && inState ? named.filter((id) => inState.includes(id)) : (named ?? inState);
    const where: Prisma.SpeakerWhereInput = {
      ...(ids ? { id: { in: ids } } : {}),
      ...(query.gender ? { gender: query.gender } : {}),
      ...(query.region ? { region: query.region } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.speaker.findMany({ where, orderBy: { code: "desc" }, skip: query.skip, take: query.take }),
      this.db.speaker.count({ where }),
    ]);
    return { rows: await this.rows(rows), total };
  }

  /** How many people stand in each consent state, and the voices of those not erased, so the list shows what it lacks. */
  async counts(): Promise<SpeakerCountsView> {
    const counts: SpeakerCountsView = {
      all: 0,
      VALID: 0,
      EXPIRED: 0,
      REVOKED: 0,
      NONE: 0,
      gender: { MALE: 0, FEMALE: 0, unknown: 0 },
      region: { BAC: 0, TRUNG: 0, NAM: 0, unknown: 0 },
    };
    for (const state of (await this.states()).values()) {
      counts.all += 1;
      counts[state] += 1;
    }
    const voices = await this.db.speaker.groupBy({ by: ["gender", "region"], where: { erasedAt: null }, _count: { _all: true } });
    for (const one of voices) {
      counts.gender[one.gender ?? "unknown"] += one._count._all;
      counts.region[one.region ?? "unknown"] += one._count._all;
    }
    return counts;
  }

  async get(id: string): Promise<SpeakerView> {
    const speaker = await this.db.speaker.findUnique({ where: { id } });
    if (!speaker) {
      throw new NotFoundException("SPEAKER_NOT_FOUND");
    }
    const [row] = await this.rows([speaker]);
    const [consents, byStatus, voiceprints, boards, former, model] = await Promise.all([
      this.db.consent.findMany({ where: { speakerId: id }, orderBy: [{ signedOn: "desc" }, { createdAt: "desc" }], include: { recordedBy: { select: { name: true } } } }),
      this.db.sample.groupBy({ by: ["status"], where: { speakerId: id }, _count: { _all: true } }),
      this.db.voiceprint.findMany({ where: { speakerId: id }, orderBy: { createdAt: "desc" }, select: { model: true, speechMs: true, createdAt: true } }),
      this.db.deviceRecorder.findMany({
        where: { speakerId: id },
        orderBy: [{ removedAt: { sort: "desc", nulls: "first" } }, { addedAt: "desc" }],
        select: { deviceId: true, addedAt: true, removedAt: true, device: { select: { name: true } } },
      }),
      speaker.formerId ? this.db.speaker.findUnique({ where: { id: speaker.formerId }, select: { code: true } }) : null,
      this.speakerClient.model(),
    ]);
    const count = (status: "REVIEW" | "REJECTED") => byStatus.find((one) => one.status === status)?._count._all ?? 0;
    const day = today(this.zone);
    return {
      ...row,
      note: speaker.note,
      consents: consents.map((one) => this.consentView(one, day)),
      review: count("REVIEW"),
      rejected: count("REJECTED"),
      createdAt: speaker.createdAt.toISOString(),
      voiceprints: voiceprints.map((one) => ({ ...one, createdAt: one.createdAt.toISOString(), current: one.model === model })),
      boards: boards.map((one) => ({
        deviceId: one.deviceId,
        name: one.device.name,
        addedAt: one.addedAt.toISOString(),
        removedAt: one.removedAt?.toISOString() ?? null,
      })),
      formerCode: former?.code ?? null,
    };
  }

  /** Put a speaker in the registry with the consent they signed; the code comes from the sequence, so it is never reused. */
  async create(body: CreateSpeakerDto, viewer: Viewer): Promise<SpeakerView> {
    const code = await nextCode(this.db);
    const speaker = await this.db.speaker.create({
      data: {
        code,
        name: body.name,
        gender: body.gender ?? null,
        region: body.region ?? null,
        birthYear: body.birthYear ?? null,
        note: body.note?.trim() || null,
        createdById: viewer.userId,
        consents: { create: { ...consentData(body.consent), recordedById: viewer.userId } },
      },
    });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.SPEAKER_CREATE,
      subject: AUDIT_SUBJECTS.SPEAKER,
      subjectId: speaker.id,
      meta: { code, purposes: body.consent.purposes, signedOn: body.consent.signedOn },
    });
    return this.get(speaker.id);
  }

  async update(id: string, body: UpdateSpeakerDto, viewer: Viewer): Promise<SpeakerView> {
    const before = await this.live(id);
    const patch = { name: body.name, gender: body.gender, region: body.region, birthYear: body.birthYear, note: body.note === undefined ? undefined : body.note.trim() || null };
    await this.db.speaker.update({ where: { id }, data: patch });
    await this.bus.emitAsync(SPEAKER_EDITED, id);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.SPEAKER_UPDATE,
      subject: AUDIT_SUBJECTS.SPEAKER,
      subjectId: id,
      meta: trail(before, patch),
    });
    return this.get(id);
  }

  async addConsent(id: string, body: ConsentDto, viewer: Viewer): Promise<SpeakerView> {
    await this.live(id);
    const consent = await this.db.consent.create({ data: { speakerId: id, ...consentData(body), recordedById: viewer.userId } });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.CONSENT_ADD,
      subject: AUDIT_SUBJECTS.SPEAKER,
      subjectId: id,
      meta: { consentId: consent.id, purposes: body.purposes, signedOn: body.signedOn, expiresOn: body.expiresOn ?? null },
    });
    return this.get(id);
  }

  /** Revoke a consent; samples already kept stay until the speaker's voice is erased, as the consent's withdrawal asks. */
  async revokeConsent(id: string, consentId: string, viewer: Viewer): Promise<SpeakerView> {
    const revoked = await this.db.consent.updateMany({ where: { id: consentId, speakerId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (revoked.count === 0) {
      throw new NotFoundException("CONSENT_NOT_FOUND");
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.CONSENT_REVOKE,
      subject: AUDIT_SUBJECTS.SPEAKER,
      subjectId: id,
      meta: { consentId },
    });
    await this.bus.emitAsync(CONSENT_REVOKED, id);
    return this.get(id);
  }

  /** Revoke every consent a speaker still holds, each through revokeConsent (KEHOACH 10.12). */
  async revokeAll(id: string, viewer: Viewer): Promise<void> {
    const speaker = await this.db.speaker.findUnique({ where: { id }, select: { consents: { where: { revokedAt: null }, select: { id: true } } } });
    if (!speaker) {
      throw new NotFoundException("SPEAKER_NOT_FOUND");
    }
    if (speaker.consents.length === 0) {
      throw new ConflictException("CONSENT_NONE");
    }
    for (const consent of speaker.consents) {
      await this.revokeConsent(id, consent.id, viewer);
    }
  }

  /** Put somebody the owner added on a board's page in the registry, with the consent they ticked there; the owner is who
   *  recorded it (KEHOACH 10.7). */
  async signUp(tx: Prisma.TransactionClient, fields: SignUp, recordedById: string, formerId: string | null = null): Promise<Speaker> {
    const code = await nextCode(tx);
    return tx.speaker.create({ data: { code, ...fields, formerId, consents: { create: { ...this.boardConsent(), recordedById } } } });
  }

  /** The consent ticked again on a board's page by somebody whose last one no longer holds. */
  async consentAgain(tx: Prisma.TransactionClient, speakerId: string, recordedById: string): Promise<void> {
    await tx.consent.create({ data: { speakerId, ...this.boardConsent(), recordedById } });
  }

  /** Whether a speaker may record today: a valid consent for learning or testing (KEHOACH 1.4). */
  async mayRecord(speakerId: string, client: Prisma.TransactionClient = this.db): Promise<boolean> {
    const consents = await client.consent.findMany({ where: { speakerId, revokedAt: null } });
    const day = today(this.zone);
    return consents.some((one) => stateOf(one, day) === "VALID");
  }

  /** Each speaker's purposes of the consents holding today (KEHOACH 1.4); a speaker with none maps to an empty set. */
  async purposesOf(speakerIds: string[]): Promise<Map<string, Set<ConsentPurpose>>> {
    const consents = await this.db.consent.findMany({ where: { speakerId: { in: speakerIds }, revokedAt: null } });
    const day = today(this.zone);
    const held = new Map(speakerIds.map((id) => [id, new Set<ConsentPurpose>()]));
    for (const consent of consents.filter((one) => holds(one, day))) {
      consent.purposes.forEach((purpose) => held.get(consent.speakerId)?.add(purpose));
    }
    return held;
  }

  /** Erase a voice on request: every sample and every file under the speaker's code, every consent revoked, the name
   *  gone, every dataset holding it withdrawn; the code stays taken, so no one else ever carries it (KEHOACH 1.4). */
  async erase(id: string, viewer: Viewer): Promise<ErasedSpeakerView> {
    const speaker = await this.live(id);
    const files = await this.minio.removePrefix(SAMPLE_BUCKET, `${speaker.code}/`);
    const now = new Date();
    const [samples] = await this.db.$transaction([
      this.db.sample.deleteMany({ where: { speakerId: id } }),
      this.db.consent.updateMany({ where: { speakerId: id, revokedAt: null }, data: { revokedAt: now } }),
      this.db.recordingSession.updateMany({ where: { speakerId: id, closedAt: null }, data: { closedAt: now } }),
      this.db.speaker.update({ where: { id }, data: { name: null, note: null, birthYear: null, erasedAt: now } }),
    ]);
    const answers = (await this.bus.emitAsync(VOICE_ERASED, { code: speaker.code } satisfies VoiceErased)) as number[];
    const datasets = answers.reduce((sum, one) => sum + one, 0);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.SPEAKER_ERASE,
      subject: AUDIT_SUBJECTS.SPEAKER,
      subjectId: id,
      meta: { code: speaker.code, samples: samples.count, files, datasets },
    });
    return { samples: samples.count, files, datasets };
  }

  // A speaker whose voice is erased takes no change but none is needed: their row only keeps the code taken.
  private async live(id: string): Promise<Speaker> {
    const speaker = await this.db.speaker.findUnique({ where: { id } });
    if (!speaker) {
      throw new NotFoundException("SPEAKER_NOT_FOUND");
    }
    if (speaker.erasedAt) {
      throw new ConflictException("SPEAKER_ERASED");
    }
    return speaker;
  }

  private async rows(speakers: Speaker[]): Promise<SpeakerRowView[]> {
    const ids = speakers.map((one) => one.id);
    const [states, totals, accepted] = await Promise.all([
      this.states(ids),
      this.db.sample.groupBy({ by: ["speakerId"], where: { speakerId: { in: ids } }, _count: { _all: true } }),
      this.db.sample.groupBy({ by: ["speakerId"], where: { speakerId: { in: ids }, status: "ACCEPTED" }, _count: { _all: true } }),
    ]);
    const totalOf = new Map(totals.map((one) => [one.speakerId, one._count._all]));
    const acceptedOf = new Map(accepted.map((one) => [one.speakerId, one._count._all]));
    return speakers.map((one) => ({
      id: one.id,
      code: one.code,
      name: one.name,
      gender: one.gender,
      region: one.region,
      birthYear: one.birthYear,
      consent: states.get(one.id) ?? "NONE",
      samples: totalOf.get(one.id) ?? 0,
      accepted: acceptedOf.get(one.id) ?? 0,
      erasedAt: one.erasedAt?.toISOString() ?? null,
    }));
  }

  // Each speaker's best consent today, of the given speakers or of all of them.
  private async states(ids?: string[]): Promise<Map<string, ConsentState>> {
    const [speakers, consents] = await Promise.all([
      this.db.speaker.findMany({ where: ids ? { id: { in: ids } } : {}, select: { id: true } }),
      this.db.consent.findMany({ where: ids ? { speakerId: { in: ids } } : {} }),
    ]);
    const day = today(this.zone);
    const held = new Map<string, ConsentState[]>(speakers.map((one) => [one.id, []]));
    for (const consent of consents) {
      held.get(consent.speakerId)?.push(stateOf(consent, day));
    }
    return new Map([...held].map(([id, states]) => [id, bestOf(states)]));
  }

  // Ticked today on the page, for learning and testing, with no end: the page offers no other terms.
  private boardConsent(): Pick<Consent, "purposes" | "scope" | "signedOn" | "expiresOn"> {
    return { purposes: BOARD_PURPOSES, scope: BOARD_PAGE_SCOPE, signedOn: new Date(`${today(this.zone)}T00:00:00.000Z`), expiresOn: null };
  }

  private consentView(consent: Held, day: string): ConsentView {
    return {
      id: consent.id,
      purposes: consent.purposes,
      scope: consent.scope,
      signedOn: dayOf(consent.signedOn) ?? "",
      expiresOn: dayOf(consent.expiresOn),
      revokedAt: consent.revokedAt?.toISOString() ?? null,
      state: stateOf(consent, day),
      recordedBy: consent.recordedBy?.name ?? null,
    };
  }

  private async named(term: string): Promise<string[]> {
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT s."id" FROM "Speaker" s
       WHERE ${foldedHas(Prisma.sql`coalesce(s."name", '')`, term)} OR ${codeHas(Prisma.sql`s."code"`, term)}`;
    return rows.map((one) => one.id);
  }
}

// The code comes from the sequence, so it is never given twice, not even after an erase.
async function nextCode(client: Prisma.TransactionClient): Promise<string> {
  const [{ next }] = await client.$queryRaw<{ next: bigint }[]>`SELECT nextval('"Speaker_code_seq"') AS next`;
  return `spk_${String(next).padStart(CODE_DIGITS, "0")}`;
}

function consentData(body: ConsentDto): Pick<Consent, "purposes" | "scope" | "signedOn" | "expiresOn"> {
  return {
    purposes: body.purposes,
    scope: body.scope,
    signedOn: new Date(`${body.signedOn}T00:00:00.000Z`),
    expiresOn: body.expiresOn ? new Date(`${body.expiresOn}T00:00:00.000Z`) : null,
  };
}
