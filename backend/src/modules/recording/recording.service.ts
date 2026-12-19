import { createHash, randomUUID } from "node:crypto";
import type { Readable } from "node:stream";

import { BadRequestException, ConflictException, Injectable, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma, RecordingSession, SampleStyle } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import type { SampleView } from "../samples/dto/sample.dto.js";
import { SAMPLE_WITH, SamplesService, type HeldSample } from "../samples/samples.service.js";
import { RegistryService, SAMPLE_BUCKET } from "../speakers/registry.service.js";
import { BoardWorkService } from "./board-work.service.js";
import type { ListSessionsDto, OpenSessionDto, SessionDefaultsView, SessionRowView, SessionSlotView, SessionView, UploadSampleDto } from "./dto/recording.dto.js";
import { saidText, slotKey, slotsOf } from "./slots.js";
import { readWav } from "./wav.js";

const MS_PER_S = 1000;
// 16 kHz, one channel, two bytes a sample, past a header and the odd chunk a browser adds.
const BYTES_PER_S = 32_000;
const HEADER_SLACK_BYTES = 4096;
// A slot holds once a sample is accepted, waits for a person, or is still being checked.
const HOLDING = new Set(["ACCEPTED", "REVIEW", "PENDING"]);
const FILLED = new Set(["ACCEPTED", "REVIEW"]);

const DEVICE_SHOWN = { deviceId: true, name: true, online: true } as const;
type Opened = RecordingSession & {
  speaker: { id: string; code: string; name: string | null };
  openedBy: { name: string } | null;
  device: { deviceId: string; name: string | null; online: boolean } | null;
};
const SESSION_WITH = { speaker: { select: { id: true, code: true, name: true } }, openedBy: { select: { name: true } }, device: { select: DEVICE_SHOWN } } as const;

/** Recording sessions (KEHOACH 10.7): a speaker with a valid consent, phrases, styles and takes; each sample comes in as a
 *  WAV made in the browser, or from the session's board through BoardWorkService, and goes to the samples queue. */
@Injectable()
export class RecordingService {
  private readonly styles: SampleStyle[];
  private readonly takes: number;
  private readonly maxMs: number;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly audit: AuditService,
    private readonly registry: RegistryService,
    private readonly samples: SamplesService,
    private readonly work: BoardWorkService,
    config: ConfigService<Env, true>,
  ) {
    this.styles = config.get("SAMPLE_STYLES", { infer: true }).split(",") as SampleStyle[];
    this.takes = config.get("SAMPLE_TAKES", { infer: true });
    this.maxMs = config.get("SAMPLE_MAX_SECONDS", { infer: true }) * MS_PER_S;
  }

  /** The styles and takes a session asks when its opener picks none. */
  defaults(): SessionDefaultsView {
    return { styles: this.styles, takes: this.takes };
  }

  async open(body: OpenSessionDto, viewer: Viewer): Promise<SessionView> {
    const speaker = await this.db.speaker.findUnique({ where: { id: body.speakerId } });
    if (!speaker || speaker.erasedAt) {
      throw new NotFoundException("SPEAKER_NOT_FOUND");
    }
    if (!(await this.registry.mayRecord(speaker.id))) {
      throw new ConflictException("CONSENT_MISSING");
    }
    const phrases = body.phraseIds?.length
      ? await this.db.phrase.findMany({ where: { id: { in: body.phraseIds }, active: true } })
      : await this.db.phrase.findMany({ where: { active: true }, orderBy: [{ kind: "asc" }, { text: "asc" }] });
    if (body.phraseIds?.length && phrases.length !== body.phraseIds.length) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["phraseIds"] });
    }
    const kinds = new Map(phrases.map((one) => [one.id, one.kind]));
    const order = body.phraseIds?.length ? body.phraseIds : phrases.map((one) => one.id);
    const read = order.filter((id) => kinds.get(id) !== "WAKE_NEAR");
    const wakes = new Set(read.filter((id) => kinds.get(id) === "WAKE"));
    const wakeOf = new Map(phrases.map((one) => [one.id, one.wakeId]));
    // Look-alikes come along only with their own wake word unless they were asked for by name (KEHOACH 10.7).
    const near = order.filter((id) => kinds.get(id) === "WAKE_NEAR" && (body.phraseIds?.length || wakes.has(wakeOf.get(id) ?? "")));
    if (read.length + near.length === 0) {
      throw new ConflictException("PHRASES_NONE");
    }
    const session = await this.db.recordingSession.create({
      data: {
        speakerId: speaker.id,
        source: "BROWSER",
        phraseIds: read,
        nearIds: near,
        styles: body.styles ?? this.styles,
        takes: body.takes ?? this.takes,
        openedById: viewer.userId,
      },
    });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.SESSION_OPEN,
      subject: AUDIT_SUBJECTS.SESSION,
      subjectId: session.id,
      meta: { speaker: speaker.code, phrases: read.length, near: near.length, styles: this.styles, takes: this.takes },
    });
    return this.get(session.id);
  }

  async list(query: ListSessionsDto): Promise<Page<SessionRowView>> {
    const where: Prisma.RecordingSessionWhereInput = {
      ...(query.speakerId ? { speakerId: query.speakerId } : {}),
      ...(query.open === undefined ? {} : { closedAt: query.open ? null : { not: null } }),
      ...(query.deviceId ? { deviceId: query.deviceId } : {}),
      ...(query.source ? { source: query.source } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.recordingSession.findMany({ where, orderBy: [{ openedAt: "desc" }, { id: "desc" }], skip: query.skip, take: query.take, include: SESSION_WITH }),
      this.db.recordingSession.count({ where }),
    ]);
    const filled = await this.db.sample.findMany({
      where: { sessionId: { in: rows.map((one) => one.id) }, status: { in: ["ACCEPTED", "REVIEW"] } },
      select: { sessionId: true, phraseId: true, style: true, take: true },
      distinct: ["sessionId", "phraseId", "style", "take"],
    });
    return {
      rows: rows.map((one) => this.row(one, filled.filter((sample) => sample.sessionId === one.id).length)),
      total,
    };
  }

  async get(id: string): Promise<SessionView> {
    const session = await this.db.recordingSession.findUnique({ where: { id }, include: SESSION_WITH });
    if (!session) {
      throw new NotFoundException("SESSION_NOT_FOUND");
    }
    const [phrases, samples] = await Promise.all([
      this.db.phrase.findMany({ where: { id: { in: [...session.phraseIds, ...session.nearIds] } }, select: { id: true, text: true, kind: true } }),
      this.db.sample.findMany({ where: { sessionId: id }, orderBy: { createdAt: "desc" }, include: SAMPLE_WITH }),
    ]);
    const latest = new Map<string, HeldSample>();
    for (const sample of samples) {
      const key = `${sample.phraseId}|${sample.style}|${sample.take}`;
      if (!latest.has(key)) {
        latest.set(key, sample);
      }
    }
    const slots: SessionSlotView[] = slotsOf(session).map((slot) => {
      const sample = latest.get(slotKey(slot));
      return { ...slot, sample: sample ? this.samples.view(sample) : null };
    });
    const byId = new Map(phrases.map((one) => [one.id, { ...one, text: saidText(one, session.lead) }]));
    return {
      ...this.row(session, slots.filter((slot) => slot.sample && FILLED.has(slot.sample.status)).length),
      phrases: [...session.phraseIds, ...session.nearIds].flatMap((phraseId) => byId.get(phraseId) ?? []),
      styles: session.styles,
      takes: session.takes,
      maxSeconds: this.maxMs / MS_PER_S,
      slots,
    };
  }

  async close(id: string, viewer: Viewer): Promise<SessionView> {
    const closed = await this.db.recordingSession.updateMany({ where: { id, closedAt: null }, data: { closedAt: new Date() } });
    if (closed.count === 0) {
      await this.get(id);
      throw new ConflictException("SESSION_CLOSED");
    }
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.SESSION_CLOSE, subject: AUDIT_SUBJECTS.SESSION, subjectId: id });
    const view = await this.get(id);
    if (view.device) {
      await this.work.publish(view.device.deviceId);
    }
    return view;
  }

  /** Keep one sample of a session's slot: a 16 kHz mono 16-bit WAV, under the speaker's code in the samples bucket, then
   *  queue its check. A slot holding a sample accepted, waiting or being checked takes no other. */
  async upload(id: string, slot: UploadSampleDto, body: Readable): Promise<SampleView> {
    const session = await this.db.recordingSession.findUnique({ where: { id }, include: { speaker: true } });
    if (!session) {
      throw new NotFoundException("SESSION_NOT_FOUND");
    }
    if (session.closedAt) {
      throw new ConflictException("SESSION_CLOSED");
    }
    if (session.source !== "BROWSER") {
      throw new ConflictException("SESSION_ON_BOARD");
    }
    if (!slotsOf(session).some((one) => slotKey(one) === slotKey(slot))) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["phraseId", "style", "take"] });
    }
    const held = await this.db.sample.findFirst({
      where: { sessionId: id, phraseId: slot.phraseId, style: slot.style, take: slot.take },
      orderBy: { createdAt: "desc" },
      select: { status: true },
    });
    if (held && HOLDING.has(held.status)) {
      throw new ConflictException("SLOT_TAKEN");
    }
    if (!(await this.registry.mayRecord(session.speakerId))) {
      throw new ConflictException("CONSENT_MISSING");
    }
    const file = await this.bytesOf(body);
    let facts: ReturnType<typeof readWav>;
    try {
      facts = readWav(file);
    } catch {
      throw new BadRequestException("WAV_INVALID");
    }
    if (facts.durationMs > this.maxMs) {
      throw new BadRequestException("WAV_TOO_LONG");
    }
    const sampleId = randomUUID();
    const objectKey = `${session.speaker.code}/${session.id}/${sampleId}.wav`;
    await this.minio.store(SAMPLE_BUCKET, objectKey, file);
    const sample = await this.db.sample.create({
      data: {
        id: sampleId,
        source: "BROWSER",
        sessionId: session.id,
        speakerId: session.speakerId,
        phraseId: slot.phraseId,
        style: slot.style,
        take: slot.take,
        objectKey,
        sha256: createHash("sha256").update(file).digest("hex"),
        sizeBytes: file.length,
        durationMs: facts.durationMs,
        rateHz: facts.rateHz,
        channels: facts.channels,
      },
      include: SAMPLE_WITH,
    });
    await this.samples.ask(sample.id);
    this.samples.tell(session.id);
    return this.samples.view(sample);
  }

  private row(session: Opened, done: number): SessionRowView {
    return {
      id: session.id,
      speaker: session.speaker,
      source: session.source,
      done,
      total: slotsOf(session).length,
      openedAt: session.openedAt.toISOString(),
      closedAt: session.closedAt?.toISOString() ?? null,
      openedBy: session.openedBy?.name ?? null,
      device: session.device,
    };
  }

  // Read past the ceiling rather than stop, so the answer reaches the sender; at twice it, stop all the same.
  private async bytesOf(body: Readable): Promise<Buffer> {
    const ceiling = (this.maxMs / MS_PER_S) * BYTES_PER_S + HEADER_SLACK_BYTES;
    const parts: Buffer[] = [];
    let sizeBytes = 0;
    for await (const chunk of body as AsyncIterable<Buffer>) {
      sizeBytes += chunk.byteLength;
      if (sizeBytes > ceiling * 2) {
        break;
      }
      if (sizeBytes <= ceiling) {
        parts.push(chunk);
      }
    }
    if (sizeBytes > ceiling) {
      throw new PayloadTooLargeException("BODY_TOO_LARGE");
    }
    return Buffer.concat(parts);
  }
}
