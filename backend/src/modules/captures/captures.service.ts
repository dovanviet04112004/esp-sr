import { Readable } from "node:stream";

import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma, type Capture, type CaptureMode, type Detection, type Device } from "@prisma/client";
import sharp from "sharp";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo, decodeCursor, encodeCursor } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { dayWindow } from "../../common/local-day.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { CAPTURE_BUCKET } from "./capture-intake.service.js";
import type {
  CaptureBoardCountView,
  CaptureCountsView,
  CaptureDetailView,
  TranscriptView,
  CaptureFilterDto,
  CaptureView,
  DeletedCapturesView,
  ListCapturesDto,
} from "./dto/capture.dto.js";

export type CaptureFile = "image" | "note" | "thumb";

type Held = Capture & { device: Pick<Device, "deviceId" | "name">; detections: Detection[] };

const HELD = {
  device: { select: { deviceId: true, name: true } },
  detections: { orderBy: [{ scorePermille: "desc" }, { id: "asc" }] },
} as const satisfies Prisma.CaptureInclude;

// The counts a choice of one filter shows leave that filter out, so each option says what picking it would give.
type Facet = "mode" | "label" | "device";

const WAITING_SHOWN = 20;
const BOARDS_SHOWN = 200;
// Typed as people write a day here: 4/12, 4/12/2026, or 2026-12-04.
const DAY_MONTH = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?$/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const BYTE_RANGE = /^bytes=(\d*)-(\d*)$/;
const JPEG = "image/jpeg";

// Kept beside the picture it shrinks, so the side in its name tells a stale size from the current one.
function thumbKeyOf(imageKey: string, sidePx: number): string {
  return `${imageKey}.thumb${sidePx}.jpg`;
}

async function bytesOf(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream) {
    parts.push(Buffer.isBuffer(part) ? part : Buffer.from(part as Uint8Array));
  }
  return Buffer.concat(parts);
}

/** The picture upright and no larger than sidePx on its longest side; null when sharp cannot read it. */
async function shrink(picture: Buffer, sidePx: number, quality: number): Promise<Buffer | null> {
  try {
    return await sharp(picture, { failOn: "none" })
      .rotate()
      .resize({ width: sidePx, height: sidePx, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality })
      .toBuffer();
  } catch {
    return null;
  }
}

interface Media {
  stream: Readable;
  type: string;
  bytes: number;
  range: { start: number; end: number } | null;
  sha256: string | null;
  name: string;
}

function isoDay(year: number, month: number, day: number): string | null {
  const at = new Date(Date.UTC(year, month - 1, day));
  const fits = at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
  return fits ? at.toISOString().slice(0, 10) : null;
}

/** The calendar day a search term names, in the system's zone when it names no year. */
export function typedDay(term: string, zone: string, now = new Date()): string | null {
  const iso = ISO_DAY.exec(term);
  if (iso) {
    return isoDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }
  const local = DAY_MONTH.exec(term);
  if (!local) {
    return null;
  }
  const year = local[3] ? Number(local[3]) : Number(new Intl.DateTimeFormat("en", { timeZone: zone, year: "numeric" }).format(now));
  return isoDay(year, Number(local[2]), Number(local[1]));
}

// Prisma keeps DateTime as UTC in timestamp columns; an ISO instant read in UTC compares right whatever the session's zone.
function utc(at: Date): Prisma.Sql {
  return Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

function anyOf(parts: (Prisma.Sql | null)[]): Prisma.Sql {
  const kept = parts.filter((part): part is Prisma.Sql => part !== null);
  return kept.length === 0 ? Prisma.sql`FALSE` : Prisma.sql`(${Prisma.join(kept, " OR ")})`;
}

/** The single range of a Range header that fits the file; null asks for all of it, as a header it cannot serve does. */
function rangeOf(header: string | undefined, bytes: number): { start: number; end: number } | null {
  const asked = header ? BYTE_RANGE.exec(header.trim()) : null;
  if (!asked || (asked[1] === "" && asked[2] === "") || bytes === 0) {
    return null;
  }
  const start = asked[1] === "" ? Math.max(0, bytes - Number(asked[2])) : Number(asked[1]);
  const end = asked[1] === "" || asked[2] === "" ? bytes - 1 : Math.min(Number(asked[2]), bytes - 1);
  return start <= end && start < bytes ? { start, end } : null;
}

/** One journal note Đóng gói ghi chú packs: the object of its WAV and the words it carries (KEHOACH 10.9). */
export interface JournalNote {
  id: string;
  deviceId: string;
  noteKey: string;
  noteMs: number;
  noteText: string;
  source: string | null;
}

/** The journal notes a filter shows: all with a WAV, those still without words, those with only the machine's words. */
export interface JournalNoteTally {
  all: number;
  noText: number;
  asrOnly: number;
  editedMs: number;
  everyMs: number;
}

const WORDED = Prisma.sql`c."noteText" IS NOT NULL AND btrim(c."noteText") <> ''`;
const MACHINE_ONLY = Prisma.sql`coalesce(c."transcript"->>'source', '') = 'ASR'`;

/** Board C's captures as people read them: a list, its counts, one capture, and its files through signed links (KEHOACH 10.12). */
@Injectable()
export class CapturesService {
  private readonly log = new Logger(CapturesService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly links: SignedLinks,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
    private readonly bus: EventEmitter2,
  ) {}

  /** The journal notes with words a filter shows this viewer, oldest first, the machine's unedited words only when asked. */
  async notesFor(viewer: Viewer, query: CaptureFilterDto, withAsr: boolean, limit: number): Promise<JournalNote[]> {
    const where = this.where(viewer, { ...query, mode: "JOURNAL" });
    const edited = withAsr ? Prisma.empty : Prisma.sql`AND NOT (${MACHINE_ONLY})`;
    const rows = await this.db.$queryRaw<(Omit<JournalNote, "noteMs"> & { noteMs: number | bigint })[]>`
      SELECT c."id", c."deviceId", c."noteKey", c."noteMs", c."noteText", c."transcript"->>'source' AS "source"
        FROM "Capture" c JOIN "Device" d ON d."deviceId" = c."deviceId"
       WHERE ${where} AND c."noteKey" IS NOT NULL AND ${WORDED} ${edited}
       ORDER BY c."listedAt", c."id"
       LIMIT ${limit}`;
    return rows.map((row) => ({ ...row, noteMs: Number(row.noteMs) }));
  }

  /** How the journal notes a filter shows this viewer split by the words they carry. */
  async noteTally(viewer: Viewer, query: CaptureFilterDto): Promise<JournalNoteTally> {
    const where = this.where(viewer, { ...query, mode: "JOURNAL" });
    const [row] = await this.db.$queryRaw<Record<keyof JournalNoteTally, bigint | number | null>[]>`
      SELECT count(*) AS "all",
             count(*) FILTER (WHERE NOT (${WORDED})) AS "noText",
             count(*) FILTER (WHERE ${WORDED} AND ${MACHINE_ONLY}) AS "asrOnly",
             coalesce(sum(c."noteMs") FILTER (WHERE ${WORDED} AND NOT (${MACHINE_ONLY})), 0) AS "editedMs",
             coalesce(sum(c."noteMs") FILTER (WHERE ${WORDED}), 0) AS "everyMs"
        FROM "Capture" c JOIN "Device" d ON d."deviceId" = c."deviceId"
       WHERE ${where} AND c."noteKey" IS NOT NULL`;
    return {
      all: Number(row?.all ?? 0),
      noText: Number(row?.noText ?? 0),
      asrOnly: Number(row?.asrOnly ?? 0),
      editedMs: Number(row?.editedMs ?? 0),
      everyMs: Number(row?.everyMs ?? 0),
    };
  }

  /** A journal note's WAV as the captures bucket holds it; null when the object is gone. */
  noteBytes(noteKey: string): Promise<Readable | null> {
    return this.minio.read(CAPTURE_BUCKET, noteKey);
  }

  /** One page of the captures this viewer may see, newest first, matched and filtered in SQL. */
  async list(viewer: Viewer, query: ListCapturesDto): Promise<Page<CaptureView>> {
    const where = this.where(viewer, query);
    const after = query.cursor ? this.resume(query.cursor) : Prisma.empty;
    const [found, counted] = await Promise.all([
      this.db.$queryRaw<{ id: string }[]>`
        SELECT c."id" FROM "Capture" c JOIN "Device" d ON d."deviceId" = c."deviceId"
         WHERE ${where} ${after}
         ORDER BY c."listedAt" DESC, c."id" DESC
         LIMIT ${query.take + 1}`,
      this.db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS "n" FROM (
          SELECT 1 FROM "Capture" c JOIN "Device" d ON d."deviceId" = c."deviceId" WHERE ${where} LIMIT ${COUNT_CEILING + 1}
        ) t`,
    ]);
    // One row past the page says whether another page exists.
    const rows = await this.load(found.slice(0, query.take).map((row) => row.id));
    const last = rows.at(-1);
    return {
      rows: rows.map((row) => this.viewOf(row)),
      ...countedTo(Number(counted[0]?.n ?? 0)),
      next: found.length > query.take && last ? encodeCursor(last.listedAt, last.id) : null,
    };
  }

  /** The totals of the filtered set, each filter's choices counted under the others, and boards still sending late. */
  async counts(viewer: Viewer, query: CaptureFilterDto): Promise<CaptureCountsView> {
    const from = Prisma.sql`"Capture" c JOIN "Device" d ON d."deviceId" = c."deviceId"`;
    const [totals, boxes, modes, labels, devices, waiting] = await Promise.all([
      this.db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS "n" FROM ${from} WHERE ${this.where(viewer, query)}`,
      this.db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS "n" FROM ${from} JOIN "Detection" x ON x."captureId" = c."id" WHERE ${this.where(viewer, query)}`,
      this.db.$queryRaw<{ key: CaptureMode; n: bigint }[]>`
        SELECT c."mode" AS "key", count(*) AS "n" FROM ${from} WHERE ${this.where(viewer, query, "mode")} GROUP BY c."mode"`,
      this.db.$queryRaw<{ key: string; n: bigint }[]>`
        SELECT x."name" AS "key", count(DISTINCT c."id") AS "n" FROM ${from} JOIN "Detection" x ON x."captureId" = c."id"
         WHERE ${this.where(viewer, query, "label")} GROUP BY x."name"`,
      this.db.$queryRaw<{ key: string; name: string | null; n: bigint }[]>`
        SELECT c."deviceId" AS "key", d."name", count(*) AS "n" FROM ${from} WHERE ${this.where(viewer, query, "device")}
         GROUP BY c."deviceId", d."name" ORDER BY "n" DESC, c."deviceId" LIMIT ${BOARDS_SHOWN}`,
      this.waiting(viewer),
    ]);
    const tally = { PHOTO: 0, JOURNAL: 0 };
    for (const row of modes) {
      tally[row.key] = Number(row.n);
    }
    return {
      total: Number(totals[0]?.n ?? 0),
      boxes: Number(boxes[0]?.n ?? 0),
      modes: tally,
      labels: Object.fromEntries(labels.map((row) => [row.key, Number(row.n)])),
      devices: devices.map((row) => ({ deviceId: row.key, name: row.name, count: Number(row.n) })),
      waiting,
    };
  }

  async detail(viewer: Viewer, id: string): Promise<CaptureDetailView> {
    const capture = await this.db.capture.findFirst({ where: { id, ...this.seen(viewer) }, include: HELD });
    if (!capture) {
      throw new NotFoundException("CAPTURE_NOT_FOUND");
    }
    return {
      ...this.viewOf(capture),
      imageBytes: capture.imageBytes,
      noteBytes: capture.noteBytes,
      noteDropped: capture.noteDropped,
      sensors: (capture.sensors as object | null) ?? null,
      transcript: (capture.transcript as unknown as TranscriptView | null) ?? null,
    };
  }

  /** Delete for good the captures among ids this viewer may see: rows, boxes and arrivals at once, then the files no row
   *  points at any more (KEHOACH 10.6). The board never sends them again, since each was acked. */
  async remove(viewer: Viewer, ids: string[]): Promise<DeletedCapturesView> {
    const found = await this.db.capture.findMany({
      where: { id: { in: ids }, ...this.seen(viewer) },
      select: { id: true, deviceId: true, boot: true, captureSeq: true, imageKey: true, noteKey: true, ownerId: true },
    });
    if (found.length === 0) {
      return { deleted: 0 };
    }
    const gone = found.map((one) => one.id);
    await this.db.$transaction([
      this.db.capture.deleteMany({ where: { id: { in: gone } } }),
      this.db.captureArrival.deleteMany({
        where: { OR: found.map((one) => ({ deviceId: one.deviceId, boot: one.boot, captureSeq: one.captureSeq })) },
      }),
    ]);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.CAPTURE_DELETE,
      subject: AUDIT_SUBJECTS.CAPTURE,
      subjectId: gone[0],
      meta: { count: gone.length, ids: gone },
    });
    await this.dropFiles(found.flatMap((one) => [one.imageKey, one.noteKey]).filter((key): key is string => key !== null));
    for (const one of new Map(found.map((capture) => [`${capture.deviceId} ${capture.ownerId ?? ""}`, capture])).values()) {
      this.bus.emit(BOARD_FEED, {
        feed: "capture",
        deviceId: one.deviceId,
        ownerId: one.ownerId,
        active: true,
        body: { removed: gone },
      } satisfies BoardFeed);
    }
    return { deleted: gone.length };
  }

  /** A capture's picture or note, all of it or the byte range asked, when the link's signature opens it.
   *  @return the stream and its headers, with the seconds a browser may keep it */
  async open(id: string, file: CaptureFile, exp: string, sig: string, range?: string): Promise<Media & { keepS: number }> {
    const keepS = this.links.secondsLeft(this.pathOf(id, file), Number(exp), sig);
    if (keepS === 0) {
      throw new NotFoundException("CAPTURE_NOT_FOUND");
    }
    const capture = await this.db.capture.findUnique({ where: { id } });
    if (file === "thumb") {
      return { ...(await this.thumbOf(capture)), keepS };
    }
    const key = file === "image" ? capture?.imageKey : capture?.noteKey;
    if (!capture || !key) {
      throw new NotFoundException("CAPTURE_NOT_FOUND");
    }
    const bytes = file === "image" ? capture.imageBytes : capture.noteBytes;
    const part = rangeOf(range, bytes);
    const stream = await this.minio.read(CAPTURE_BUCKET, key, part?.start ?? 0, part ? part.end - part.start + 1 : undefined);
    if (!stream) {
      throw new NotFoundException("CAPTURE_NOT_FOUND");
    }
    return {
      stream,
      bytes,
      range: part,
      type: file === "image" ? JPEG : "audio/wav",
      sha256: file === "image" ? capture.imageSha256 : capture.noteSha256,
      name: `B${capture.boot}_${String(capture.captureSeq).padStart(6, "0")}.${file === "image" ? "jpg" : "wav"}`,
      keepS,
    };
  }

  // Made on the first view and kept; a file sharp cannot read goes to the grid whole, as the picture route sends it.
  private async thumbOf(capture: Capture | null): Promise<Media> {
    if (!capture?.imageKey) {
      throw new NotFoundException("CAPTURE_NOT_FOUND");
    }
    const sidePx = this.config.get("CAPTURE_THUMB_PX", { infer: true });
    const key = thumbKeyOf(capture.imageKey, sidePx);
    const name = `B${capture.boot}_${String(capture.captureSeq).padStart(6, "0")}_small.jpg`;
    const kept = await this.minio.read(CAPTURE_BUCKET, key);
    let thumb = kept ? await bytesOf(kept) : null;
    if (!thumb) {
      const whole = await this.minio.read(CAPTURE_BUCKET, capture.imageKey);
      if (!whole) {
        throw new NotFoundException("CAPTURE_NOT_FOUND");
      }
      const picture = await bytesOf(whole);
      thumb = await shrink(picture, sidePx, this.config.get("CAPTURE_THUMB_QUALITY", { infer: true }));
      if (!thumb) {
        return { stream: Readable.from([picture]), bytes: picture.length, range: null, type: JPEG, sha256: capture.imageSha256, name };
      }
      await this.minio.store(CAPTURE_BUCKET, key, thumb);
    }
    return { stream: Readable.from([thumb]), bytes: thumb.length, range: null, type: JPEG, sha256: null, name };
  }

  // A USER sees the captures of boards taken in and given to them, as their device list shows (KEHOACH 10.4).
  // Files are named by their sha256, so a same picture kept by another capture keeps its file.
  private async dropFiles(keys: string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }
    const [captures, arrivals] = await Promise.all([
      this.db.capture.findMany({ where: { OR: [{ imageKey: { in: keys } }, { noteKey: { in: keys } }] }, select: { imageKey: true, noteKey: true } }),
      this.db.captureArrival.findMany({ where: { objectKey: { in: keys } }, select: { objectKey: true } }),
    ]);
    const kept = new Set([...captures.flatMap((one) => [one.imageKey, one.noteKey]), ...arrivals.map((one) => one.objectKey)]);
    const unused = [...new Set(keys)].filter((key) => !kept.has(key));
    const sidePx = this.config.get("CAPTURE_THUMB_PX", { infer: true });
    try {
      await this.minio.remove(CAPTURE_BUCKET, [...unused, ...unused.map((key) => thumbKeyOf(key, sidePx))]);
    } catch (err) {
      this.log.warn(`capture files left in MinIO: ${unused.length}: ${String(err)}`);
    }
  }

  // A USER sees the captures taken while a board was theirs, whoever holds it now (KEHOACH 10.7).
  private seen(viewer: Viewer): Prisma.CaptureWhereInput {
    return viewer.role === "USER" ? { ownerId: viewer.userId } : {};
  }

  private scope(viewer: Viewer): Prisma.Sql {
    return viewer.role === "USER" ? Prisma.sql`c."ownerId" = ${viewer.userId}` : Prisma.sql`TRUE`;
  }

  private where(viewer: Viewer, query: CaptureFilterDto, facet?: Facet): Prisma.Sql {
    const zone = this.config.get("APP_TIMEZONE", { infer: true });
    const parts: Prisma.Sql[] = [this.scope(viewer)];
    if (query.deviceId && facet !== "device") {
      parts.push(Prisma.sql`c."deviceId" = ${query.deviceId}`);
    }
    if (query.mode && facet !== "mode") {
      parts.push(Prisma.sql`c."mode" = ${query.mode}::"CaptureMode"`);
    }
    if (query.label && facet !== "label") {
      parts.push(Prisma.sql`EXISTS (SELECT 1 FROM "Detection" l WHERE l."captureId" = c."id" AND l."name" = ${query.label})`);
    }
    if (query.from) {
      parts.push(Prisma.sql`c."listedAt" >= ${utc(dayWindow(query.from, zone).from)}`);
    }
    if (query.to) {
      parts.push(Prisma.sql`c."listedAt" < ${utc(dayWindow(query.to, zone).to)}`);
    }
    const term = query.search?.trim().normalize("NFC");
    if (term) {
      parts.push(this.matching(term, query.labels ?? [], zone));
    }
    return Prisma.join(parts, " AND ");
  }

  private matching(term: string, labels: string[], zone: string): Prisma.Sql {
    const day = typedDay(term, zone);
    const window = day ? dayWindow(day, zone) : null;
    const name = Prisma.sql`x."name"`;
    const boxes = anyOf([codeHas(name, term), labels.length > 0 ? Prisma.sql`${name} IN (${Prisma.join(labels)})` : null]);
    return anyOf([
      codeHas(Prisma.sql`c."deviceId"`, term),
      foldedHas(Prisma.sql`coalesce(d."name", '')`, term),
      foldedHas(Prisma.sql`coalesce(c."noteText", '')`, term),
      Prisma.sql`EXISTS (SELECT 1 FROM "Detection" x WHERE x."captureId" = c."id" AND ${boxes})`,
      window ? Prisma.sql`(c."listedAt" >= ${utc(window.from)} AND c."listedAt" < ${utc(window.to)})` : null,
    ]);
  }

  private resume(cursor: string): Prisma.Sql {
    const key = decodeCursor(cursor);
    const at = new Date(key.sortValue);
    if (Number.isNaN(at.getTime())) {
      throw new BadRequestException("CURSOR_INVALID");
    }
    return Prisma.sql`AND (c."listedAt" < ${utc(at)} OR (c."listedAt" = ${utc(at)} AND c."id" < ${key.id}))`;
  }

  // A record in with its picture or note not yet whole: the board sends the capture again from its card (KEHOACH 10.6).
  private async waiting(viewer: Viewer): Promise<CaptureBoardCountView[]> {
    const rows = await this.db.$queryRaw<{ key: string; name: string | null; n: bigint }[]>`
      SELECT a."deviceId" AS "key", d."name", count(*) AS "n"
        FROM "CaptureArrival" a JOIN "Device" d ON d."deviceId" = a."deviceId"
       WHERE a."kind" = 'RECORD' AND ${viewer.role === "USER" ? Prisma.sql`d."ownerId" = ${viewer.userId}` : Prisma.sql`TRUE`}
         AND NOT EXISTS (
           SELECT 1 FROM "Capture" c
            WHERE c."deviceId" = a."deviceId" AND c."boot" = a."boot" AND c."captureSeq" = a."captureSeq" AND c."uptimeMs" = a."uptimeMs")
       GROUP BY a."deviceId", d."name"
       ORDER BY "n" DESC, a."deviceId"
       LIMIT ${WAITING_SHOWN}`;
    return rows.map((row) => ({ deviceId: row.key, name: row.name, count: Number(row.n) }));
  }

  private async load(ids: string[]): Promise<Held[]> {
    const rows = await this.db.capture.findMany({ where: { id: { in: ids } }, include: HELD });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  private pathOf(id: string, file: CaptureFile): string {
    return `/captures/${id}/${file}`;
  }

  private viewOf(row: Held): CaptureView {
    return {
      id: row.id,
      device: row.device,
      boot: Number(row.boot),
      captureSeq: Number(row.captureSeq),
      mode: row.mode,
      takenAt: row.takenAt?.toISOString() ?? null,
      clock: row.clock,
      listedAt: row.listedAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      late: row.late,
      imageLink: row.imageKey ? this.links.sign(this.pathOf(row.id, "image")) : null,
      thumbLink: row.imageKey ? this.links.sign(this.pathOf(row.id, "thumb")) : null,
      noteLink: row.noteKey ? this.links.sign(this.pathOf(row.id, "note")) : null,
      noteMs: row.noteMs,
      noteText: row.noteText,
      width: row.width,
      height: row.height,
      detectMs: row.detectMs,
      boxes: row.detections.map(({ name, scorePermille, x1, y1, x2, y2 }) => ({ name, scorePermille, x1, y1, x2, y2 })),
    };
  }
}
