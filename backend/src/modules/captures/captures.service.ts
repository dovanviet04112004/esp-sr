import type { Readable } from "node:stream";

import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma, type Capture, type CaptureMode, type Detection, type Device, type JournalEntry } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo, decodeCursor, encodeCursor } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { dayWindow } from "../../common/local-day.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, foldedHas, PARTS_OUT, PrismaService, RECORD_ALONE } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { CAPTURE_BUCKET } from "./capture-intake.service.js";
import { answersOf } from "./entries.js";
import { NO_ACTIVITY } from "./dto/capture.dto.js";
import type {
  CaptureBoardCountView,
  CaptureCountsView,
  CaptureDetailView,
  CaptureEntryView,
  CaptureFilterDto,
  CaptureQualityView,
  CaptureView,
  DeletedCapturesView,
  ListCapturesDto,
  TranscriptView,
} from "./dto/capture.dto.js";

export type CaptureFile = "image" | "note";

type Voiced = Capture & { noteSpeakers: { speakerId: string | null; score: number | null; speaker: { code: string; name: string | null } | null }[] };
type Entry = Pick<JournalEntry, "id" | "name" | "boot" | "activityId" | "assignedById" | "state" | "rule"> & { captures: Voiced[] };
type Held = Voiced & {
  device: Pick<Device, "deviceId" | "name">;
  detections: Detection[];
  entry: Entry | null;
};

// The newest score of a note, of whichever model the speaker service ran last (KEHOACH 10.18).
const VOICED = {
  noteSpeakers: { orderBy: { scoredAt: "desc" }, take: 1, select: { speakerId: true, score: true, speaker: { select: { code: true, name: true } } } },
} as const satisfies Prisma.CaptureInclude;

const HELD = {
  ...VOICED,
  device: { select: { deviceId: true, name: true } },
  detections: { orderBy: [{ scorePermille: "desc" }, { id: "asc" }] },
  entry: {
    select: {
      id: true,
      name: true,
      boot: true,
      activityId: true,
      assignedById: true,
      state: true,
      rule: true,
      captures: { orderBy: [{ listedAt: "asc" }, { uptimeMs: "asc" }], include: VOICED },
    },
  },
} as const satisfies Prisma.CaptureInclude;

// An entry a board guided stands in the list as one capture: its last picture that passed, else its last picture, else its
// note (KEHOACH 10.17). One a person put under a kind of work is an entry of its own, so it always stands for itself.
const FACE = Prisma.sql`(c."entryId" IS NULL OR c."id" = (
  SELECT f."id" FROM "Capture" f WHERE f."entryId" = c."entryId"
   ORDER BY (f."imageBytes" > 0 OR f."width" IS NOT NULL) DESC, (f."qualityOk" IS NOT FALSE) DESC, f."listedAt" DESC, f."id" DESC
   LIMIT 1))`;

// The counts a choice of one filter shows leave that filter out, so each option says what picking it would give.
type Facet = "mode" | "label" | "vision" | "device" | "quality" | "activity";

const WAITING_SHOWN = 20;
const BOARDS_SHOWN = 200;
// Typed as people write a day here: 4/12, 4/12/2026, or 2026-12-04.
const DAY_MONTH = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?$/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const BYTE_RANGE = /^bytes=(\d*)-(\d*)$/;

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
    const where = this.listed(viewer, query);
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
    const [totals, boxes, modes, labels, versions, devices, waiting, qualities, activities] = await Promise.all([
      this.db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS "n" FROM ${from} WHERE ${this.listed(viewer, query)}`,
      this.db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS "n" FROM ${from} JOIN "Detection" x ON x."captureId" = c."id" WHERE ${this.listed(viewer, query)}`,
      this.db.$queryRaw<{ key: CaptureMode; n: bigint }[]>`
        SELECT c."mode" AS "key", count(*) AS "n" FROM ${from} WHERE ${this.listed(viewer, query, "mode")} GROUP BY c."mode"`,
      this.db.$queryRaw<{ key: string; n: bigint }[]>`
        SELECT x."name" AS "key", count(DISTINCT c."id") AS "n" FROM ${from} JOIN "Detection" x ON x."captureId" = c."id"
         WHERE ${this.listed(viewer, query, "label")} GROUP BY x."name"`,
      this.db.$queryRaw<{ key: string; n: bigint }[]>`
        SELECT c."visionVersion" AS "key", count(*) AS "n" FROM ${from}
         WHERE ${this.listed(viewer, query, "vision")} AND c."visionVersion" IS NOT NULL GROUP BY c."visionVersion"`,
      this.db.$queryRaw<{ key: string; name: string | null; n: bigint }[]>`
        SELECT c."deviceId" AS "key", d."name", count(*) AS "n" FROM ${from} WHERE ${this.listed(viewer, query, "device")}
         GROUP BY c."deviceId", d."name" ORDER BY "n" DESC, c."deviceId" LIMIT ${BOARDS_SHOWN}`,
      this.waiting(viewer),
      this.db.$queryRaw<{ ok: boolean; n: bigint }[]>`
        SELECT c."qualityOk" AS "ok", count(*) AS "n" FROM ${from}
         WHERE ${this.listed(viewer, query, "quality")} AND c."qualityOk" IS NOT NULL GROUP BY c."qualityOk"`,
      this.db.$queryRaw<{ key: string; name: string | null; n: bigint }[]>`
        SELECT coalesce(j."key", ${NO_ACTIVITY}) AS "key", (array_agg(j."name" ORDER BY j."startedAt" DESC))[1] AS "name", count(*) AS "n"
          FROM ${from} LEFT JOIN "JournalEntry" j ON j."id" = c."entryId" WHERE ${this.listed(viewer, query, "activity")}
         GROUP BY 1 ORDER BY "n" DESC, 1 LIMIT ${BOARDS_SHOWN}`,
    ]);
    const tally = { PHOTO: 0, JOURNAL: 0 };
    for (const row of modes) {
      tally[row.key] = Number(row.n);
    }
    return {
      total: Number(totals[0]?.n ?? 0),
      boxes: Number(boxes[0]?.n ?? 0),
      modes: tally,
      qualities: {
        SHORT: Number(qualities.find((row) => !row.ok)?.n ?? 0),
        OK: Number(qualities.find((row) => row.ok)?.n ?? 0),
      },
      activities: activities.map((row) => ({ key: row.key, name: row.name, count: Number(row.n) })),
      labels: Object.fromEntries(labels.map((row) => [row.key, Number(row.n)])),
      versions: Object.fromEntries(versions.map((row) => [row.key, Number(row.n)])),
      devices: devices.map((row) => ({ deviceId: row.key, name: row.name, count: Number(row.n) })),
      waiting,
    };
  }

  async detail(viewer: Viewer, id: string): Promise<CaptureDetailView> {
    const capture = await this.db.capture.findFirst({ where: { id, ...this.seen(viewer) }, include: HELD });
    if (!capture) {
      throw new NotFoundException("CAPTURE_NOT_FOUND");
    }
    return this.detailOf(capture);
  }

  /** Delete for good the captures among ids this viewer may see, each with the rest of its entry, which stands in the list as
   *  that one: rows, boxes and arrivals at once, then the files no row points at any more. An empty RECORD arrival stays under
   *  each name, so what the board still sends of it is acked and dropped (KEHOACH 10.6). */
  async remove(viewer: Viewer, ids: string[]): Promise<DeletedCapturesView> {
    const asked = await this.db.capture.findMany({ where: { id: { in: ids }, ...this.seen(viewer) }, select: { id: true, entryId: true } });
    const found = await this.db.capture.findMany({
      where: { OR: [{ id: { in: asked.map((one) => one.id) } }, { entryId: { in: asked.flatMap((one) => one.entryId ?? []) } }] },
      select: {
        id: true,
        deviceId: true,
        boot: true,
        captureSeq: true,
        uptimeMs: true,
        receivedAt: true,
        imageKey: true,
        noteKey: true,
        ownerId: true,
        entryId: true,
      },
    });
    if (found.length === 0) {
      return { deleted: 0 };
    }
    const gone = found.map((one) => one.id);
    const names = { OR: found.map(({ deviceId, boot, captureSeq }) => ({ deviceId, boot, captureSeq })) };
    // A file that came under a name but fits no capture, as one of another size, goes with it.
    const came = await this.db.captureArrival.findMany({ where: { ...names, objectKey: { not: null } }, select: { objectKey: true } });
    await this.db.$transaction([
      this.db.capture.deleteMany({ where: { id: { in: gone } } }),
      this.db.captureArrival.deleteMany({ where: names }),
      this.db.captureArrival.createMany({
        data: found.map(({ deviceId, boot, captureSeq, uptimeMs, receivedAt }) => ({ deviceId, boot, captureSeq, kind: "RECORD", uptimeMs, receivedAt })),
        skipDuplicates: true,
      }),
      // An entry with nothing left to show goes with its last capture.
      this.db.journalEntry.deleteMany({ where: { id: { in: found.flatMap((one) => one.entryId ?? []) }, captures: { none: {} } } }),
    ]);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.CAPTURE_DELETE,
      subject: AUDIT_SUBJECTS.CAPTURE,
      subjectId: gone[0],
      meta: { count: gone.length, ids: gone },
    });
    const files = [...found.flatMap((one) => [one.imageKey, one.noteKey]), ...came.map((one) => one.objectKey)];
    await this.dropFiles(files.filter((key): key is string => key !== null));
    for (const one of new Map(found.map((capture) => [`${capture.deviceId} ${capture.ownerId ?? ""}`, capture])).values()) {
      this.bus.emit(BOARD_FEED, {
        feed: "capture",
        deviceId: one.deviceId,
        ownerId: one.ownerId,
        active: true,
        body: { removed: gone },
      } satisfies BoardFeed);
    }
    return { deleted: asked.length };
  }

  /** A capture's picture or note, all of it or the byte range asked, when the link's signature opens it.
   *  @return the stream and its headers, with the seconds a browser may keep it */
  async open(id: string, file: CaptureFile, exp: string, sig: string, range?: string): Promise<Media & { keepS: number }> {
    const keepS = this.links.secondsLeft(this.pathOf(id, file), Number(exp), sig);
    if (keepS === 0) {
      throw new NotFoundException("CAPTURE_NOT_FOUND");
    }
    const capture = await this.db.capture.findUnique({ where: { id } });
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
      type: file === "image" ? "image/jpeg" : "audio/wav",
      sha256: file === "image" ? capture.imageSha256 : capture.noteSha256,
      name: `B${capture.boot}_${String(capture.captureSeq).padStart(6, "0")}.${file === "image" ? "jpg" : "wav"}`,
      keepS,
    };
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
    try {
      await this.minio.remove(CAPTURE_BUCKET, unused);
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

  private listed(viewer: Viewer, query: CaptureFilterDto, facet?: Facet): Prisma.Sql {
    return Prisma.sql`${FACE} AND ${this.where(viewer, query, facet)}`;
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
    if (query.vision && facet !== "vision") {
      parts.push(Prisma.sql`c."visionVersion" = ${query.vision}`);
    }
    if (query.quality && facet !== "quality") {
      parts.push(Prisma.sql`c."qualityOk" = ${query.quality === "OK"}`);
    }
    if (query.activity && facet !== "activity") {
      parts.push(
        query.activity === NO_ACTIVITY
          ? Prisma.sql`c."entryId" IS NULL`
          : Prisma.sql`EXISTS (SELECT 1 FROM "JournalEntry" e WHERE e."id" = c."entryId" AND e."key" = ${query.activity})`,
      );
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
      Prisma.sql`EXISTS (SELECT 1 FROM "JournalEntry" j JOIN "Capture" n ON n."entryId" = j."id" WHERE j."id" = c."entryId"
        AND (${foldedHas(Prisma.sql`j."name"`, term)} OR ${foldedHas(Prisma.sql`coalesce(n."noteText", '')`, term)}))`,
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

  // A capture whose picture or note is still out, and a sample whose record waits for its recording: the board has them on
  // its card and sends them again (KEHOACH 10.6).
  private async waiting(viewer: Viewer): Promise<CaptureBoardCountView[]> {
    const owned = viewer.role === "USER" ? Prisma.sql`d."ownerId" = ${viewer.userId}` : Prisma.sql`TRUE`;
    const rows = await this.db.$queryRaw<{ key: string; name: string | null; n: bigint }[]>`
      SELECT w."deviceId" AS "key", d."name", count(*) AS "n"
        FROM (
          SELECT c."deviceId" FROM "Capture" c WHERE ${this.scope(viewer)} AND ${PARTS_OUT}
          UNION ALL
          SELECT a."deviceId" FROM "CaptureArrival" a JOIN "Device" d ON d."deviceId" = a."deviceId" WHERE ${owned} AND ${RECORD_ALONE}
        ) w JOIN "Device" d ON d."deviceId" = w."deviceId"
       GROUP BY w."deviceId", d."name"
       ORDER BY "n" DESC, w."deviceId"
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

  // The note said for the same entry goes with each of its pictures, as the note of "ghi nhật ký" goes with its one.
  private spokenFor(row: Held): Voiced {
    return row.noteBytes > 0 ? row : (row.entry?.captures.filter((one) => one.noteBytes > 0).at(-1) ?? row);
  }

  private detailOf(row: Held): CaptureDetailView {
    const note = this.spokenFor(row);
    return {
      ...this.viewOf(row),
      imageBytes: row.imageBytes,
      noteBytes: note.noteBytes,
      noteDropped: note.noteDropped,
      sensors: (row.sensors as object | null) ?? null,
      transcript: (note.transcript as unknown as TranscriptView | null) ?? null,
    };
  }

  private entryOf(row: Held, entry: Entry): CaptureEntryView {
    const guided = entry.boot !== null;
    return {
      id: entry.id,
      activityId: entry.activityId,
      name: entry.name,
      guided,
      state: entry.state,
      step: row.step,
      attempt: row.attempt,
      actions: guided ? answersOf(entry, entry.captures) : [],
      shots: guided
        ? entry.captures.map((one) => ({
            id: one.id,
            step: one.step,
            listedAt: one.listedAt.toISOString(),
            imageLink: one.imageKey ? this.links.sign(this.pathOf(one.id, "image")) : null,
            imageComing: one.imageBytes > 0 && one.imageKey === null,
            noteMs: one.noteMs,
            ok: one.qualityOk,
          }))
        : [],
    };
  }

  private viewOf(row: Held): CaptureView {
    const note = this.spokenFor(row);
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
      imageComing: row.imageBytes > 0 && row.imageKey === null,
      noteLink: note.noteKey ? this.links.sign(this.pathOf(note.id, "note")) : null,
      noteComing: note.noteBytes > 0 && note.noteKey === null,
      noteMs: note.noteMs,
      noteText: note.noteText,
      noteSpeaker: note.noteSpeakers[0]
        ? { code: note.noteSpeakers[0].speaker?.code ?? null, name: note.noteSpeakers[0].speaker?.name ?? null, score: note.noteSpeakers[0].score }
        : null,
      noteId: note.id,
      width: row.width,
      height: row.height,
      detectMs: row.detectMs,
      visionVersion: row.visionVersion,
      boxes: row.detections.map(({ name, scorePermille, x1, y1, x2, y2 }) => ({ name, scorePermille, x1, y1, x2, y2 })),
      quality: (row.quality as CaptureQualityView | null) ?? null,
      entry: row.entry && this.entryOf(row, row.entry),
    };
  }
}
