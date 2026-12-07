import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";

import { BadRequestException, ConflictException, Injectable, NotFoundException, PayloadTooLargeException, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma, type JobStatus } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { metered, MinioService } from "../../common/storage/minio.service.js";
import { NotZipError, unsafeEntries, zipEntryBytes, zipIndex, type ZipEntry } from "../../common/storage/zip-index.js";
import { storedZip, ZipTooLargeError, type ZipMember } from "../../common/storage/zip-write.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { CapturesService, type JournalNote } from "../captures/captures.service.js";
import { JobsService } from "../jobs/jobs.service.js";
import type {
  CreateImportDto,
  ImportCountsView,
  ImportDetailView,
  ImportRejectView,
  ImportState,
  ImportView,
  ListImportsDto,
  NotesCountView,
  NotesFilterDto,
  PackNotesDto,
} from "./dto/import.dto.js";

export const IMPORT_BUCKET = "imports";
const SCREEN_GOAL = "import-screen";
const AUDIO = /\.(wav|flac|mp3)$/i;
// A directory this large lists over a million files, past any corpus a browser uploads.
const DIRECTORY_MAX_BYTES = 134_217_728;
const FIRST_REJECTS = 200;
const SCREENED_AGAIN: JobStatus[] = ["FAILED", "CANCELLED"];
const HELD = { createdBy: { select: { name: true } }, job: { select: { status: true } } } as const;
const MS_PER_S = 1000;
const NOTES_DIR = "notes";
const NOTES_LIST = "metadata.tsv";
// The owner keeps no consent box on a pack (KEHOACH 10.14): the licence says what the corpus is.
const NOTES_LICENSE = "Dữ liệu nội bộ: ghi chú nhật ký";
// The listing the import layout reads at the corpus root, and the most of it the api reads to check it (KEHOACH 10.9).
const LISTING = "metadata.tsv";
const LISTING_MAX_BYTES = 67_108_864;
const LISTING_COLUMNS = ["file", "text"];
const WINDOWS_DRIVE = /^[A-Za-z]:/;

function outside(path: string): boolean {
  return path.startsWith("/") || WINDOWS_DRIVE.test(path) || path.includes("\\") || path.split("/").includes("..");
}
// The import layout reads metadata.tsv as tab-separated text without quoting (KEHOACH 10.9).
const NOTES_HEADER = "file\ttext\tspeaker\ttext_source\n";

function tsvCell(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

type Held = Prisma.ImportBatchGetPayload<{ include: typeof HELD }>;

function stateOf(held: Pick<Held, "job" | "way" | "sha256">): ImportState {
  if (held.job) {
    return held.job.status;
  }
  return held.way === "UPLOAD" && held.sha256 === null ? "UPLOADING" : "UNQUEUED";
}

function viewOf(held: Held): ImportView {
  const reasons = (held.reasons as Record<string, number> | null) ?? null;
  return {
    id: held.id,
    name: held.name,
    kind: held.kind,
    source: held.source,
    license: held.license,
    way: held.way,
    state: stateOf(held),
    sizeBytes: held.sizeBytes === null ? null : Number(held.sizeBytes),
    sha256: held.sha256,
    jobId: held.jobId,
    clips: held.clips,
    kept: held.kept,
    reasons,
    createdBy: held.createdBy?.name ?? null,
    createdAt: held.createdAt.toISOString(),
  };
}

function inState(state: ImportState): Prisma.ImportBatchWhereInput {
  if (state === "UPLOADING") {
    return { jobId: null, way: "UPLOAD", sha256: null };
  }
  if (state === "UNQUEUED") {
    return { jobId: null, OR: [{ way: "SERVER" }, { sha256: { not: null } }] };
  }
  return { job: { status: state } };
}

/** Corpora imported on the web, each screened by import-screen on a worker (KEHOACH 10.9). */
@Injectable()
export class ImportsService {
  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
    private readonly captures: CapturesService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async list(query: ListImportsDto): Promise<Page<ImportView>> {
    const term = query.search?.trim();
    const where: Prisma.ImportBatchWhereInput = {
      AND: [
        term
          ? {
              OR: [
                { name: { contains: term, mode: "insensitive" } },
                { source: { contains: term, mode: "insensitive" } },
                { license: { contains: term, mode: "insensitive" } },
              ],
            }
          : {},
        query.kind ? { kind: query.kind } : {},
        query.state ? inState(query.state) : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.importBatch.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: query.skip, take: query.take, include: HELD }),
      this.db.importBatch.count({ where }),
    ]);
    return { rows: rows.map(viewOf), total };
  }

  async counts(): Promise<ImportCountsView> {
    const rows = await this.db.importBatch.findMany({ select: { kind: true, way: true, sha256: true, job: { select: { status: true } } } });
    const counts: ImportCountsView = { all: rows.length, byKind: { SPEECH: 0, NOISE: 0, RIR: 0 }, byState: {} };
    for (const row of rows) {
      counts.byKind[row.kind] += 1;
      const state = stateOf(row);
      counts.byState[state] = (counts.byState[state] ?? 0) + 1;
    }
    return counts;
  }

  /** One import; the first time it is opened after its job is done, the screening table is read into it. */
  async get(id: string): Promise<ImportDetailView> {
    let held = await this.found(id);
    if (held.job?.status === "DONE" && held.clips === null) {
      held = (await this.readReport(held)) ?? held;
    }
    return { ...viewOf(held), firstRejects: (held.firstRejects as ImportRejectView[] | null) ?? [] };
  }

  async create(body: CreateImportDto, viewer: Viewer): Promise<ImportDetailView> {
    const made = await this.db.importBatch
      .create({ data: { ...body, createdById: viewer.userId }, include: HELD })
      .catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new ConflictException("IMPORT_TAKEN");
        }
        throw error;
      });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.IMPORT_CREATE,
      subject: AUDIT_SUBJECTS.IMPORT,
      subjectId: made.id,
      meta: { name: made.name, kind: made.kind, way: made.way, source: made.source, license: made.license },
    });
    if (made.way === "SERVER") {
      await this.queue(made, viewer, true);
    }
    return this.get(made.id);
  }

  /** Stream one corpus zip into MinIO, check its directory, and queue its screening; a refused zip leaves nothing. */
  async upload(id: string, body: Readable, declaredBytes: number | null, viewer: Viewer): Promise<ImportDetailView> {
    const held = await this.found(id);
    if (held.way !== "UPLOAD") {
      throw new ConflictException("IMPORT_NOT_UPLOAD");
    }
    if (held.sha256 !== null) {
      throw new ConflictException("IMPORT_HAS_ZIP");
    }
    return this.takeZip(held, body, declaredBytes, viewer);
  }

  /** How many journal notes Đóng gói ghi chú would pack from a Nhật ký filter, and how many it leaves out and why. */
  async noteCount(query: NotesFilterDto, viewer: Viewer): Promise<NotesCountView> {
    const tally = await this.captures.noteTally(viewer, query);
    const withAsr = query.withAsr ?? false;
    const notes = tally.all - tally.noText - (withAsr ? 0 : tally.asrOnly);
    const ms = withAsr ? tally.everyMs : tally.editedMs;
    return { notes, seconds: Math.round(ms / MS_PER_S), noText: tally.noText, asrOnly: tally.asrOnly, max: this.config.get("NOTES_PACK_MAX", { infer: true }) };
  }

  /** Pack the journal notes a Nhật ký filter shows into a new SPEECH import and send its zip down the upload's road (KEHOACH 10.9). */
  async packNotes(body: PackNotesDto, viewer: Viewer): Promise<ImportDetailView> {
    const max = this.config.get("NOTES_PACK_MAX", { infer: true });
    const notes = await this.captures.notesFor(viewer, body, body.withAsr ?? false, max + 1);
    if (notes.length === 0) {
      throw new BadRequestException("IMPORT_EMPTY");
    }
    if (notes.length > max) {
      throw new BadRequestException("NOTES_TOO_MANY");
    }
    const made = await this.create({ name: body.name, kind: "SPEECH", source: body.source, license: NOTES_LICENSE, way: "UPLOAD" }, viewer);
    try {
      return await this.takeZip(await this.found(made.id), storedZip(this.noteMembers(notes)), null, viewer);
    } catch (error) {
      // A pack that fails before its zip is taken leaves no import waiting for one.
      await this.db.importBatch.deleteMany({ where: { id: made.id, sha256: null } });
      throw error instanceof ZipTooLargeError ? new BadRequestException("NOTES_TOO_MANY") : error;
    }
  }

  private noteMembers(notes: JournalNote[]): ZipMember[] {
    const rows = notes.map((note) => `${NOTES_DIR}/${note.id}.wav\t${tsvCell(note.noteText)}\t${note.deviceId}\t${note.source ?? ""}\n`);
    return [
      { name: NOTES_LIST, open: () => Promise.resolve(Buffer.from(NOTES_HEADER + rows.join(""), "utf8")) },
      ...notes.map((note) => ({
        name: `${NOTES_DIR}/${note.id}.wav`,
        open: async () => {
          const bytes = await this.captures.noteBytes(note.noteKey);
          if (bytes === null) {
            throw new ConflictException("NOTE_MISSING");
          }
          return bytes;
        },
      })),
    ];
  }

  private async takeZip(held: Held, body: Readable, declaredBytes: number | null, viewer: Viewer): Promise<ImportDetailView> {
    const id = held.id;
    const maxBytes = this.config.get("IMPORT_MAX_BYTES", { infer: true });
    if (declaredBytes !== null && declaredBytes > maxBytes) {
      throw new PayloadTooLargeException("BODY_TOO_LARGE");
    }
    const key = `${held.name}/${randomUUID()}.zip`;
    const sent = metered(body, maxBytes);
    try {
      await this.minio.storeStream(IMPORT_BUCKET, key, sent.body, declaredBytes ?? undefined);
    } catch (error) {
      sent.release();
      await this.drop(key);
      throw error;
    }
    const sizeBytes = sent.sizeBytes();
    const sha256 = sent.sha256();
    let unpackedBytes: number;
    try {
      unpackedBytes = await this.checked(key, sizeBytes, maxBytes);
      const taken = await this.db.importBatch.updateMany({ where: { id, sha256: null }, data: { sha256, sizeBytes: BigInt(sizeBytes) } });
      if (taken.count === 0) {
        throw new ConflictException("IMPORT_HAS_ZIP");
      }
    } catch (error) {
      await this.drop(key);
      throw error;
    }
    try {
      await this.minio.put(IMPORT_BUCKET, `${held.name}.json`, `${JSON.stringify({ key, sha256, sizeBytes, unpackedBytes }, null, 1)}\n`);
    } catch {
      await this.db.importBatch.update({ where: { id }, data: { sha256: null, sizeBytes: null } });
      await this.drop(key);
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.IMPORT_UPLOAD,
      subject: AUDIT_SUBJECTS.IMPORT,
      subjectId: id,
      meta: { name: held.name, sha256, sizeBytes, unpackedBytes },
    });
    await this.queue(await this.found(id), viewer, true);
    return this.get(id);
  }

  /** Queue the screening again: an import whose job never queued, or whose last one failed or was cancelled. */
  async screen(id: string, viewer: Viewer): Promise<ImportDetailView> {
    const held = await this.found(id);
    const state = stateOf(held);
    if (state === "UPLOADING") {
      throw new ConflictException("IMPORT_NO_ZIP");
    }
    if (held.job && !SCREENED_AGAIN.includes(held.job.status)) {
      throw new ConflictException("IMPORT_SCREENING");
    }
    await this.queue(held, viewer, false);
    return this.get(id);
  }

  // No live worker runs import-screen: quietly the import stays UNQUEUED, asked for it is GOAL_UNAVAILABLE.
  private async queue(held: Held, viewer: Viewer, quiet: boolean): Promise<void> {
    let jobId: string;
    try {
      jobId = (await this.jobs.create({ goal: SCREEN_GOAL, params: [`IMPORT=${held.name}`, `KIND=${held.kind}`] }, viewer, "import")).id;
    } catch (error) {
      if (quiet && error instanceof ConflictException) {
        return;
      }
      throw error;
    }
    await this.db.importBatch.update({
      where: { id: held.id },
      data: { jobId, clips: null, kept: null, reasons: Prisma.DbNull, firstRejects: Prisma.DbNull },
    });
  }

  private async checked(key: string, sizeBytes: number, maxBytes: number): Promise<number> {
    let entries;
    try {
      entries = await zipIndex(this.minio, IMPORT_BUCKET, key, sizeBytes, DIRECTORY_MAX_BYTES);
    } catch (error) {
      if (error instanceof NotZipError) {
        throw new BadRequestException("IMPORT_NOT_ZIP");
      }
      throw error;
    }
    if (unsafeEntries(entries, maxBytes)) {
      throw new BadRequestException("IMPORT_UNSAFE");
    }
    if (!entries.some((entry) => !entry.directory && AUDIO.test(entry.name))) {
      throw new BadRequestException("IMPORT_EMPTY");
    }
    await this.listingChecked(key, entries);
    return entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  }

  // The root metadata.tsv as the import layout will read it: UTF-8, file and text, every file inside and in the zip, words on each row.
  private async listingChecked(key: string, entries: ZipEntry[]): Promise<void> {
    const listing = entries.find((entry) => entry.name === LISTING);
    if (!listing) {
      return;
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(await zipEntryBytes(this.minio, IMPORT_BUCKET, key, listing, LISTING_MAX_BYTES));
    } catch (error) {
      throw error instanceof NotZipError ? new BadRequestException("IMPORT_NOT_ZIP") : new BadRequestException("IMPORT_LISTING_ENCODING");
    }
    const [head = "", ...rows] = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    const columns = head.split("\t").map((one) => one.trim());
    const fileAt = columns.indexOf("file");
    const textAt = columns.indexOf("text");
    if (!LISTING_COLUMNS.every((one) => columns.includes(one))) {
      throw new BadRequestException("IMPORT_LISTING_COLUMNS");
    }
    const held = new Set(entries.filter((entry) => !entry.directory).map((entry) => entry.name));
    for (const row of rows) {
      if (row.trim() === "") {
        continue;
      }
      const cells = row.split("\t");
      const file = (cells[fileAt] ?? "").replace(/^\.\//, "");
      if (outside(file)) {
        throw new BadRequestException("IMPORT_LISTING_UNSAFE");
      }
      if (!held.has(file)) {
        throw new BadRequestException("IMPORT_LISTING_MISSING");
      }
      if ((cells[textAt] ?? "").trim() === "") {
        throw new BadRequestException("IMPORT_LISTING_TEXT");
      }
    }
  }

  // The table import-screen wrote, item, seconds and reason, read into the import once (KEHOACH 10.9).
  private async readReport(held: Held): Promise<Held | null> {
    const text = await this.minio.text(IMPORT_BUCKET, `${held.name}/report.tsv`);
    if (text === null) {
      return null;
    }
    const [header, ...lines] = text.split("\n").filter((line) => line !== "");
    const fields = (header ?? "").split("\t");
    const at = (name: string) => fields.indexOf(name);
    const reasons: Record<string, number> = {};
    const firstRejects: ImportRejectView[] = [];
    let kept = 0;
    for (const line of lines) {
      const cells = line.split("\t");
      const reason = cells[at("reason")] ?? "";
      if (reason === "") {
        kept += 1;
        continue;
      }
      reasons[reason] = (reasons[reason] ?? 0) + 1;
      if (firstRejects.length < FIRST_REJECTS) {
        const seconds = Number(cells[at("seconds")]);
        firstRejects.push({ item: cells[at("item")] ?? "", seconds: cells[at("seconds")] && Number.isFinite(seconds) ? seconds : null, reason });
      }
    }
    return this.db.importBatch.update({
      where: { id: held.id },
      data: { clips: lines.length, kept, reasons, firstRejects: firstRejects as unknown as Prisma.InputJsonValue },
      include: HELD,
    });
  }

  private async found(id: string): Promise<Held> {
    const held = await this.db.importBatch.findUnique({ where: { id }, include: HELD });
    if (!held) {
      throw new NotFoundException("IMPORT_NOT_FOUND");
    }
    return held;
  }

  private async drop(key: string): Promise<void> {
    try {
      await this.minio.remove(IMPORT_BUCKET, [key]);
    } catch {
      return;
    }
  }
}
