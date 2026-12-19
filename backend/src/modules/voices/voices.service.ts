import { createHash, randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { crc32 } from "node:zlib";

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import type { VoiceClip } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { ActivitySetPayload } from "../../common/generated/activity_set.js";
import type { ClipAskPayload } from "../../common/generated/clip_ask.js";
import { CLIP_PAYLOAD_BYTES } from "../../common/generated/journal.js";
import { CHUNK_MAGIC_U32, CHUNK_VERSION, writeChunkHeader } from "../../common/generated/vision.js";
import { SpeechClient } from "../../common/speech.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { linesAhead, wantedLines } from "../activities/activity-lines.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import type { VoiceJobView, VoiceStandingView } from "./dto/voice.dto.js";
import { clipSeconds, playableClip } from "./wav.js";

// The bucket deploy/minio/init.sh makes for the boards' voice (KEHOACH 10.17).
const VOICE_BUCKET = "voices";
/** The bus event of a line that has just got its clip; its board sets can now name it. */
export const VOICE_READY = "voice.ready";
// A claim this old is taken to be a container that died with it.
const CLAIM_LEASE_MS = 10 * 60 * 1000;
const ATTEMPTS_MAX = 3;
// First key of pg_advisory_xact_lock, so two claims never hand out one line.
const CLAIM_LOCK = 1017;
// The container asks every 10 s; three missed asks and the web says it is off.
const WORKER_SEEN_MS = 30 * 1000;
// It asks nothing while it reads a line: the model's load, its takes, and each one heard back.
const WORKER_LINE_MS = 4 * 60 * 1000;
// The accent of voice/speech.yaml's voice, as lang_vi names it: words it says alike cannot be told apart by ear.
const VOICE_ACCENT = "north";
const CLIP_ID_CHARS = 8;
const HEX = 16;
// A board reads a clip chunk by chunk: the last few stay here between its asks.
const CLIPS_KEPT = 4;

/** The id a board knows a clip by: the first eight hex digits of its file's sha256 (KEHOACH 3.22). */
export function clipId(sha256: string): string {
  return sha256.slice(0, CLIP_ID_CHARS);
}

/** Every clip a set names, each once. */
export function clipsOf(set: Pick<ActivitySetPayload, "lines" | "activities">): Set<string> {
  const named = [
    ...Object.values(set.lines),
    ...set.activities.flatMap((one) => [one.openClip, one.doneClip, ...one.actions.flatMap((action) => [action.askClip, action.missingClip])]),
  ];
  return new Set(named.filter((one): one is string => one !== undefined));
}

/** One chunk of a clip as down/clip carries it; a clip that is not there answers with a count of 0. */
export function clipChunk(clip: string, index: number, file: Buffer | null): Buffer {
  const data = file?.subarray(index * CLIP_PAYLOAD_BYTES, (index + 1) * CLIP_PAYLOAD_BYTES) ?? Buffer.alloc(0);
  const header = writeChunkHeader({
    magic: CHUNK_MAGIC_U32,
    version: CHUNK_VERSION,
    index,
    count: Math.ceil((file?.length ?? 0) / CLIP_PAYLOAD_BYTES),
    flags: 0,
    boot: 0,
    seq: parseInt(clip, HEX),
    total_bytes: file?.length ?? 0,
    crc32: crc32(data),
  });
  return Buffer.concat([header, data]);
}

async function bytesOf(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream as AsyncIterable<Buffer>) {
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** The boards' voice (KEHOACH 10.17): the lines to speak read off the activities, each clip heard back by the asr service
 *  before it is kept, and handed to boards chunk by chunk. */
@Injectable()
export class VoicesService {
  private readonly log = new Logger(VoicesService.name);
  // One api process holds this; a restart only shows the container off until its next ask.
  private workerUntil = 0;
  private readonly recent = new Map<string, Buffer>();
  private readonly speaks: boolean;

  constructor(
    private readonly db: PrismaService,
    private readonly store: MinioService,
    private readonly mqtt: MqttService,
    private readonly speech: SpeechClient,
    private readonly links: SignedLinks,
    private readonly audit: AuditService,
    private readonly bus: EventEmitter2,
    config: ConfigService<Env, true>,
  ) {
    this.speaks = config.get("VOICE_WORKER_TOKEN", { infer: true }) !== undefined;
  }

  get workerOn(): boolean {
    return Date.now() < this.workerUntil;
  }

  private workerSeen(forMs: number): void {
    this.workerUntil = Date.now() + forMs;
  }

  /** The next line without a clip, those a running vision switch needs only at its end after all others, or null when every
   *  one is spoken or given up on. */
  async claim(): Promise<VoiceJobView | null> {
    this.workerSeen(WORKER_SEEN_MS);
    await this.sweep();
    const lease = new Date(Date.now() - CLAIM_LEASE_MS);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CLAIM_LOCK}::int, 0)`;
      const [wanted, ahead] = [await wantedLines(tx), await linesAhead(tx)];
      await tx.voiceClip.createMany({ data: [...new Set([...wanted, ...ahead])].map((text) => ({ text })), skipDuplicates: true });
      const nextOf = (lines: string[]) =>
        tx.voiceClip.findFirst({
          where: { text: { in: lines }, state: "PENDING", OR: [{ claimedAt: null }, { claimedAt: { lt: lease } }] },
          orderBy: [{ attempts: "asc" }, { createdAt: "asc" }, { id: "asc" }],
          select: { id: true, text: true, round: true },
        });
      const next = (await nextOf(wanted)) ?? (await nextOf(ahead));
      if (!next) {
        return null;
      }
      const claimId = randomUUID();
      await tx.voiceClip.update({ where: { id: next.id }, data: { claimId, claimedAt: new Date() } });
      this.workerSeen(WORKER_LINE_MS);
      return { ...next, claimId };
    });
  }

  /** Keep the clip a claim answers once the asr service hears every word of its line in it.
   *  @throws UnprocessableEntityException VOICE_MISHEARD with what was heard, for the container to try its next take */
  async deliver(id: string, claimId: string, file: Buffer): Promise<void> {
    if (!playableClip(file)) {
      throw new BadRequestException("VOICE_CLIP_INVALID");
    }
    const line = await this.db.voiceClip.findFirst({ where: { id, claimId, state: "PENDING" }, select: { text: true, sha256: true } });
    if (!line) {
      throw new ConflictException("VOICE_CLAIM_STALE");
    }
    await this.hearBack(file, line.text);
    const sha256 = createHash("sha256").update(file).digest("hex");
    await this.store.store(VOICE_BUCKET, this.keyOf(sha256), file);
    const kept = await this.db.voiceClip.updateMany({
      where: { id, claimId, state: "PENDING" },
      data: { state: "READY", sha256, bytes: file.length, claimId: null, claimedAt: null, error: null },
    });
    if (kept.count === 0) {
      await this.drop([sha256]);
      throw new ConflictException("VOICE_CLAIM_STALE");
    }
    await this.drop(line.sha256 && line.sha256 !== sha256 ? [line.sha256] : []);
    // The container is a token, not a person: the entry has no actor.
    await this.audit.record({
      action: AUDIT_ACTIONS.VOICE_KEEP,
      subject: AUDIT_SUBJECTS.VOICE,
      subjectId: id,
      meta: { text: line.text, clip: clipId(sha256), seconds: clipSeconds(file.length) },
    });
    this.bus.emit(VOICE_READY, line.text);
  }

  /** Count a claim no take of which passed; past ATTEMPTS_MAX the line waits for other words. */
  async fail(id: string, claimId: string, reason: string): Promise<void> {
    const line = await this.db.voiceClip.findFirst({ where: { id, claimId, state: "PENDING" }, select: { text: true, attempts: true } });
    const attempts = (line?.attempts ?? 0) + 1;
    const counted = await this.db.voiceClip.updateMany({
      where: { id, claimId, state: "PENDING" },
      data: { attempts, state: attempts >= ATTEMPTS_MAX ? "FAILED" : "PENDING", claimId: null, claimedAt: null, error: reason },
    });
    if (!line || counted.count === 0) {
      throw new ConflictException("VOICE_CLAIM_STALE");
    }
    this.log.warn(`"${line.text}" not spoken, try ${attempts}: ${reason}`);
    if (attempts >= ATTEMPTS_MAX) {
      this.bus.emit(VOICE_READY, line.text);
    }
  }

  /** Have a line read anew, for one whose words are right and whose sound is not liked: its clip serves until the next one
   *  is kept (KEHOACH 10.17). */
  async again(id: string, viewer: Viewer): Promise<VoiceStandingView> {
    const asked = await this.db.voiceClip.updateMany({
      where: { id, state: { not: "PENDING" } },
      data: { state: "PENDING", attempts: 0, error: null, claimId: null, claimedAt: null, round: { increment: 1 } },
    });
    const row = await this.db.voiceClip.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException("VOICE_NOT_FOUND");
    }
    if (asked.count > 0) {
      await this.audit.record({
        actorId: viewer.userId,
        action: AUDIT_ACTIONS.VOICE_AGAIN,
        subject: AUDIT_SUBJECTS.VOICE,
        subjectId: id,
        meta: { text: row.text, round: row.round },
      });
    }
    return this.standingOf(row);
  }

  /** The clip id of every one of these lines that has a clip, one being read anew included. */
  async ready(lines: string[]): Promise<Map<string, string>> {
    const rows = await this.db.voiceClip.findMany({ where: { text: { in: lines }, sha256: { not: null } }, select: { text: true, sha256: true } });
    return new Map(rows.flatMap((row) => (row.sha256 ? [[row.text, clipId(row.sha256)] as const] : [])));
  }

  /** Where each of these lines stands: waiting, being read, spoken with a link to hear it, or given up on. */
  async standings(lines: string[]): Promise<Map<string, VoiceStandingView>> {
    const rows = await this.db.voiceClip.findMany({ where: { text: { in: lines } } });
    const byText = new Map(rows.map((row) => [row.text, row]));
    return new Map(lines.map((text) => [text, this.standingOf(byText.get(text))]));
  }

  /** The lines a send would have to wait for: those without a clip, the ones given up on apart, as only other words mend
   *  them. Both empty where no container is set up to speak: boards answer with tones there. */
  async unspoken(lines: string[]): Promise<{ waiting: string[]; failed: string[] }> {
    if (!this.speaks) {
      return { waiting: [], failed: [] };
    }
    const wanted = [...new Set(lines)];
    const rows = await this.db.voiceClip.findMany({ where: { text: { in: wanted } }, select: { text: true, sha256: true, state: true } });
    const spoken = new Set(rows.filter((row) => row.sha256 !== null).map((row) => row.text));
    const failed = new Set(rows.filter((row) => row.sha256 === null && row.state === "FAILED").map((row) => row.text));
    return { waiting: wanted.filter((line) => !spoken.has(line) && !failed.has(line)), failed: wanted.filter((line) => failed.has(line)) };
  }

  /** Whether no wanted line still waits for its clip, so sending the set again brings boards everything there will be. */
  async settled(): Promise<boolean> {
    const wanted = await wantedLines(this.db);
    const done = await this.db.voiceClip.count({ where: { text: { in: wanted }, state: { not: "PENDING" } } });
    return done === wanted.length;
  }

  /** A clip for a person's ear, when the link's signature opens it. */
  async open(id: string, exp: string, sig: string): Promise<{ stream: Readable; bytes: number; keepS: number }> {
    const keepS = this.links.secondsLeft(this.pathOf(id), Number(exp), sig);
    const clip = keepS > 0 ? await this.db.voiceClip.findUnique({ where: { id } }) : null;
    const stream = clip?.sha256 ? await this.store.read(VOICE_BUCKET, this.keyOf(clip.sha256)) : null;
    if (!stream || !clip?.bytes) {
      throw new NotFoundException("VOICE_NOT_FOUND");
    }
    return { stream, bytes: clip.bytes, keepS };
  }

  /** One chunk for a board taken in, of a clip its own sets name; the board asks again for an answer that is lost. */
  @OnEvent(BOARD_EVENT.clip_ask)
  async onAsk({ deviceId, payload }: BoardMessage<ClipAskPayload>): Promise<void> {
    const board = await this.db.device.findFirst({ where: { deviceId, status: "ACTIVE" }, select: { activitiesVersion: true, commandsClips: true } });
    if (!board) {
      return;
    }
    const sent = await this.db.activitySend.findFirst({ where: { deviceId, version: board.activitiesVersion ?? 0 }, select: { set: true } });
    const guided = sent === null ? null : clipsOf(sent.set as unknown as ActivitySetPayload);
    const named = board.commandsClips.includes(payload.clip) || guided?.has(payload.clip) === true;
    await this.mqtt.sendBytes("clip", deviceId, clipChunk(payload.clip, payload.index, named ? await this.fileOf(payload.clip) : null));
  }

  // A row no line wants goes with its file, unless a set some board holds still names its clip.
  private async sweep(): Promise<void> {
    const wanted = new Set([...(await wantedLines(this.db)), ...(await linesAhead(this.db))]);
    const rows = await this.db.voiceClip.findMany({ select: { id: true, text: true, sha256: true } });
    const spare = rows.filter((row) => !wanted.has(row.text));
    if (spare.length === 0) {
      return;
    }
    const held = await this.onBoards();
    const gone = spare.filter((row) => row.sha256 === null || !held.has(clipId(row.sha256)));
    await this.db.voiceClip.deleteMany({ where: { id: { in: gone.map((row) => row.id) } } });
    await this.drop(gone.flatMap((row) => row.sha256 ?? []));
  }

  private async onBoards(): Promise<Set<string>> {
    const [sets, replies] = await Promise.all([
      this.db.$queryRaw<{ set: ActivitySetPayload }[]>`
        SELECT DISTINCT ON (d."activitiesDigest") s."set"
          FROM "Device" d JOIN "ActivitySend" s ON s."deviceId" = d."deviceId" AND s."version" = d."activitiesVersion"
         ORDER BY d."activitiesDigest"`,
      this.db.$queryRaw<{ clip: string }[]>`SELECT DISTINCT unnest("commandsClips") AS "clip" FROM "Device"`,
    ]);
    return new Set([...sets.flatMap((one) => [...clipsOf(one.set)]), ...replies.map((one) => one.clip)]);
  }

  private async hearBack(file: Buffer, text: string): Promise<void> {
    const checked = await this.speech.check(file, text).catch((error: Error) => {
      this.log.warn(`asr did not check a clip: ${error.message}`);
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    });
    if ("refused" in checked) {
      throw new UnprocessableEntityException({ message: "VOICE_MISHEARD", heard: checked.refused });
    }
    if (checked.heard !== checked.said && !checked.alike.includes(VOICE_ACCENT)) {
      throw new UnprocessableEntityException({ message: "VOICE_MISHEARD", heard: checked.heard });
    }
  }

  // MinIO is not backed up (KEHOACH 10.2): a clip gone from it is spoken again, and boards that have it keep theirs.
  private async fileOf(clip: string): Promise<Buffer | null> {
    const kept = this.recent.get(clip);
    if (kept) {
      return kept;
    }
    const row = await this.db.voiceClip.findFirst({ where: { sha256: { startsWith: clip } }, select: { id: true, sha256: true } });
    if (!row?.sha256) {
      return null;
    }
    const stream = await this.store.read(VOICE_BUCKET, this.keyOf(row.sha256));
    if (!stream) {
      await this.db.voiceClip.updateMany({ where: { id: row.id, sha256: row.sha256 }, data: { state: "PENDING", sha256: null, bytes: null, attempts: 0 } });
      this.log.warn(`clip ${clip} is gone from MinIO, spoken again`);
      return null;
    }
    const file = await bytesOf(stream);
    this.recent.set(clip, file);
    for (const oldest of [...this.recent.keys()].slice(0, Math.max(0, this.recent.size - CLIPS_KEPT))) {
      this.recent.delete(oldest);
    }
    return file;
  }

  private standingOf(row: VoiceClip | undefined): VoiceStandingView {
    if (!row) {
      return { id: null, state: "QUEUED", seconds: null, link: null, error: null };
    }
    const making = row.claimedAt !== null && Date.now() - row.claimedAt.getTime() < CLAIM_LEASE_MS;
    return {
      id: row.id,
      state: row.state === "PENDING" ? (making ? "MAKING" : "QUEUED") : row.state,
      seconds: row.bytes === null ? null : clipSeconds(row.bytes),
      link: row.sha256 === null ? null : this.links.sign(this.pathOf(row.id)),
      error: row.state === "FAILED" ? row.error : null,
    };
  }

  private pathOf(id: string): string {
    return `/voices/${id}/audio`;
  }

  private keyOf(sha256: string): string {
    return `${sha256}.wav`;
  }

  // An object left behind is unreachable, as no row names it, so a failure only logs.
  private async drop(hashes: string[]): Promise<void> {
    if (hashes.length === 0) {
      return;
    }
    await this.store
      .remove(VOICE_BUCKET, hashes.map((sha256) => this.keyOf(sha256)))
      .catch((error: Error) => this.log.warn(`${hashes.length} clips left in MinIO: ${error.message}`));
  }
}
