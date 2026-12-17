import { createHash } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { Prisma, type CaptureArrival, type CaptureClock, type CaptureMode, type Device } from "@prisma/client";

import type { RecordPayload } from "../../common/generated/record.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { BOARD_EVENT, type BoardFile, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { BoardWorkService } from "../recording/board-work.service.js";
import { TrackService } from "../sensors/track.service.js";
import { entryOf, placeEntries } from "./entries.js";

// The bucket deploy/minio/init.sh makes for board C's pictures and voice notes (KEHOACH 10.6).
export const CAPTURE_BUCKET = "captures";
/** The bus event a newly stored capture with a voice note travels on, carrying its id, for the transcribe queue. */
export const NOTE_STORED = "capture.note_stored";
// A handler that throws reaches the bridge, which retries the message rather than lose it (KEHOACH 10.6).
const LOUD = { suppressErrors: false } as const;
const SUFFIX = { IMAGE: "jpg", NOTE: "wav" } as const;
const MS_PER_MIN = 60_000;

type FileKind = keyof typeof SUFFIX;
type Board = Pick<Device, "deviceId" | "ownerId">;
type CaptureName = { deviceId: string; boot: bigint; captureSeq: bigint };
type Capture = RecordPayload["capture"];
/** What a call to write() did: made the row, or filled in what a later part or a resend brought. */
type Written = { id: string; made: boolean; ownerId: string | null; heard: boolean; takenAt: Date | null };

/** The bytes of a part still to wait for: none when its record says no copy of it is left anywhere (KEHOACH 10.6). */
function due(capture: Capture, kind: FileKind): number {
  if (kind === "IMAGE") {
    return capture.sent || capture.saved ? capture.imageBytes : 0;
  }
  return capture.noteSaved ? capture.noteBytes : 0;
}

/** When the board took a capture and from what: its clock, else its record's arrival in the same run; a run that
 *  never had a clock leaves it unknown (KEHOACH 3.19). */
export function takenAt(capture: Capture, receivedAt: Date): { at: Date | null; clock: CaptureClock } {
  if (capture.utcMs !== undefined) {
    return { at: new Date(capture.utcMs), clock: "BOARD" };
  }
  if (capture.sentBoot !== capture.boot) {
    return { at: null, clock: "UNKNOWN" };
  }
  return { at: new Date(receivedAt.getTime() - (capture.sentUptimeMs - capture.uptimeMs)), clock: "RECEIVED" };
}

/** The vision image that ran detect on a capture: changing it always restarts the board, so a capture sent in the run
 *  it was taken in ran the version the board reports now; one sent from a later run takes a capture of its own run's,
 *  else stays unknown (KEHOACH 10.5). */
async function visionAt(tx: Prisma.TransactionClient, name: CaptureName, capture: Capture): Promise<string | null> {
  if (capture.sentBoot === capture.boot) {
    return (await tx.device.findUnique({ where: { deviceId: name.deviceId }, select: { visionVersion: true } }))?.visionVersion ?? null;
  }
  const sameRun = await tx.capture.findFirst({
    where: { deviceId: name.deviceId, boot: name.boot, visionVersion: { not: null } },
    select: { visionVersion: true },
  });
  return sameRun?.visionVersion ?? null;
}

/** A record that only says how a guided entry closed: the board took no picture and no note for it (KEHOACH 3.22). */
function closesOnly(payload: RecordPayload): boolean {
  return payload.entry?.end !== undefined && payload.capture.imageBytes === 0 && payload.capture.noteBytes === 0;
}

/** Who owned a board at a moment: a capture sent late from the card goes to them (KEHOACH 10.7); a board never handed over
 *  has had its owner all along. */
async function ownerAt(tx: Prisma.TransactionClient, deviceId: string, at: Date): Promise<string | null> {
  const held =
    (await tx.deviceOwnership.findFirst({ where: { deviceId, since: { lte: at } }, orderBy: { since: "desc" }, select: { ownerId: true } })) ??
    ((await tx.deviceOwnership.count({ where: { deviceId } })) === 0
      ? await tx.device.findUnique({ where: { deviceId }, select: { ownerId: true } })
      : null);
  return held?.ownerId ?? null;
}

/** Every picture runs detect, so a DETECT that firmware left on its card is a PHOTO (KEHOACH 10.6). */
export function modeOf(mode: Capture["mode"]): CaptureMode {
  return mode === "JOURNAL" ? "JOURNAL" : "PHOTO";
}

/** The deviceIds a record names, at its top and in each part, as srhost.mqtt_rx reads them. */
function named(payload: RecordPayload): string[] {
  return [payload.capture.deviceId, payload.detections?.deviceId, payload.sensors?.deviceId].filter((one): one is string => one !== undefined);
}

/** Board C's captures in from the bridge: whole files into the captures bucket, a Capture row as soon as its record comes,
 *  the files that come after it filled in, and down/ack once its every part is kept (KEHOACH 10.6); a SAMPLE record goes to
 *  its take instead (KEHOACH 10.7). One board's messages come here one at a time.
 */
@Injectable()
export class CaptureIntake {
  private readonly log = new Logger(CaptureIntake.name);
  private readonly retakeMs: number;

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly mqtt: MqttService,
    private readonly bus: EventEmitter2,
    private readonly work: BoardWorkService,
    private readonly notices: NotificationsService,
    private readonly track: TrackService,
    config: ConfigService<Env, true>,
  ) {
    this.retakeMs = config.get("NOTICE_RETAKE_MINUTES", { infer: true }) * MS_PER_MIN;
  }

  @OnEvent(BOARD_EVENT.image, LOUD)
  onImage(message: BoardMessage<BoardFile>): Promise<void> {
    return this.keepFile(message, "IMAGE");
  }

  @OnEvent(BOARD_EVENT.note, LOUD)
  onNote(message: BoardMessage<BoardFile>): Promise<void> {
    return this.keepFile(message, "NOTE");
  }

  @OnEvent(BOARD_EVENT.record, LOUD)
  async onRecord(message: BoardMessage<RecordPayload>): Promise<void> {
    const others = named(message.payload).filter((one) => one !== message.deviceId);
    if (others.length > 0) {
      this.log.warn(`record from ${message.deviceId} names ${others.join(", ")}: refused`);
      return;
    }
    const board = await this.board(message.deviceId);
    if (!board) {
      return;
    }
    const { capture } = message.payload;
    const name: CaptureName = { deviceId: board.deviceId, boot: BigInt(capture.boot), captureSeq: BigInt(capture.captureSeq) };
    if (await this.isDeleted(name, BigInt(capture.uptimeMs))) {
      await this.ack(name);
      return;
    }
    const held = {
      record: message.payload as unknown as Prisma.InputJsonValue,
      uptimeMs: BigInt(capture.uptimeMs),
      objectKey: null,
      sha256: null,
      bytes: null,
      receivedAt: message.receivedAt,
    };
    await this.db.captureArrival.upsert({
      where: { deviceId_boot_captureSeq_kind: { ...name, kind: "RECORD" } },
      create: { ...name, kind: "RECORD", ...held },
      update: held,
    });
    await this.settle(board, name, "record");
  }

  private async keepFile(message: BoardMessage<BoardFile>, kind: FileKind): Promise<void> {
    const board = await this.board(message.deviceId);
    if (!board) {
      return;
    }
    const { boot, seq, bytes } = message.payload;
    const name: CaptureName = { deviceId: board.deviceId, boot: BigInt(boot), captureSeq: BigInt(seq) };
    if (await this.isDeleted(name)) {
      return;
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    // Keyed by content, so a name handed out again after a lost NVS never overwrites an older capture's file.
    const objectKey = `${board.deviceId}/${sha256}.${SUFFIX[kind]}`;
    await this.minio.store(CAPTURE_BUCKET, objectKey, bytes);
    const held = { objectKey, sha256, bytes: bytes.length, record: Prisma.DbNull, uptimeMs: null, receivedAt: message.receivedAt };
    await this.db.captureArrival.upsert({
      where: { deviceId_boot_captureSeq_kind: { ...name, kind } },
      create: { ...name, kind, ...held },
      update: held,
    });
    await this.settle(board, name, "file");
  }

  // Only a board taken into the registry keeps captures; another's stay on its card, unacked (KEHOACH 10.6).
  private board(deviceId: string): Promise<Board | null> {
    return this.db.device.findFirst({ where: { deviceId, status: "ACTIVE" }, select: { deviceId: true, ownerId: true } });
  }

  // A deleted capture leaves a RECORD arrival with nothing in it (CapturesService.remove): the board may still send it
  // again, an ack sent while it was away being lost, and gets an ack for it instead of a new row (KEHOACH 10.6).
  private async isDeleted(name: CaptureName, uptimeMs?: bigint): Promise<boolean> {
    const left = await this.db.captureArrival.findUnique({
      where: { deviceId_boot_captureSeq_kind: { ...name, kind: "RECORD" } },
      select: { record: true, uptimeMs: true },
    });
    return left !== null && left.record === null && (uptimeMs === undefined || left.uptimeMs === uptimeMs);
  }

  private ack(name: CaptureName): Promise<void> {
    return this.mqtt.send("ack", name.deviceId, { boot: Number(name.boot), captureSeq: Number(name.captureSeq) });
  }

  // A record is acked each time it comes whole, a resend too, since the board drops its pending mark only on an ack; a file
  // acks only the record it completes, as srhost.vision does. The ack goes last: failing, it alone is tried again.
  private async settle(board: Board, name: CaptureName, by: "record" | "file"): Promise<void> {
    const arrivals = await this.db.captureArrival.findMany({ where: name });
    const record = arrivals.find((one) => one.kind === "RECORD");
    if (!record?.record || record.uptimeMs === null) {
      return;
    }
    const payload = record.record as unknown as RecordPayload;
    const { capture } = payload;
    // null: nothing to wait for; undefined: still on its way.
    const partOf = (kind: FileKind): CaptureArrival | null | undefined => {
      const bytes = due(capture, kind);
      return bytes === 0 ? null : arrivals.find((one) => one.kind === kind && one.bytes === bytes);
    };
    const image = partOf("IMAGE");
    const note = partOf("NOTE");
    const whole = image !== undefined && note !== undefined;
    if (capture.mode === "SAMPLE") {
      if (whole) {
        await this.keepSample(board, name, payload, note);
      }
      return;
    }
    if (closesOnly(payload)) {
      await this.closeEntry(name, payload, record.receivedAt);
      return;
    }
    const written = await this.write(name, payload, record.receivedAt, image, note);
    if (written) {
      // The board has already told the person at a guided entry what is wrong with the picture (KEHOACH 10.17).
      await this.tell(board, written, payload.entry ? undefined : payload.quality);
    }
    if (whole && (by === "record" || written)) {
      await this.ack(name);
    }
  }

  // Kept as no capture: its empty arrival lets a resend be acked and dropped, as a deleted capture's does.
  private async closeEntry(name: CaptureName, payload: RecordPayload, receivedAt: Date): Promise<void> {
    const at = takenAt(payload.capture, receivedAt).at ?? receivedAt;
    const entry = payload.entry;
    if (!entry) {
      return;
    }
    const { id, ownerId } = await this.db.$transaction(async (tx) => {
      const owner = await ownerAt(tx, name.deviceId, at);
      const entryId = await entryOf(tx, { deviceId: name.deviceId, boot: name.boot, ownerId: owner, at }, entry);
      await tx.captureArrival.update({
        where: { deviceId_boot_captureSeq_kind: { ...name, kind: "RECORD" } },
        data: { record: Prisma.DbNull },
      });
      return { id: entryId, ownerId: owner };
    });
    this.bus.emit(BOARD_FEED, { feed: "entry", deviceId: name.deviceId, ownerId, active: true, body: { id } } satisfies BoardFeed);
    await this.ack(name);
  }

  private async tell(board: Board, written: Written, quality: RecordPayload["quality"]): Promise<void> {
    await this.dateRuns(board.deviceId);
    await placeEntries(this.db, board.deviceId);
    if (written.heard) {
      this.bus.emit(NOTE_STORED, written.id);
    }
    if (written.made) {
      await this.tellRetake(board, written, quality);
    }
    this.bus.emit(BOARD_FEED, {
      feed: "capture",
      deviceId: board.deviceId,
      ownerId: written.ownerId,
      active: true,
      body: { id: written.id },
    } satisfies BoardFeed);
  }

  // The newest picture the board scored ends its earlier retake notice and, falling short, tells its own, while taking it
  // again still makes sense: one that comes late, or after a newer one, says nothing of the scene now (KEHOACH 10.11).
  private async tellRetake(board: Board, written: Written, quality: RecordPayload["quality"]): Promise<void> {
    if (!quality || !written.takenAt || Date.now() - written.takenAt.getTime() > this.retakeMs) {
      return;
    }
    const newer = await this.db.capture.findFirst({
      where: { deviceId: board.deviceId, listedAt: { gt: written.takenAt }, qualityOk: { not: null } },
      select: { id: true },
    });
    if (newer) {
      return;
    }
    await this.notices.retire("CAPTURE_RETAKE", board.deviceId);
    if (!quality.ok && written.ownerId) {
      await this.notices.raise(
        "CAPTURE_RETAKE",
        { type: "CAPTURE", id: written.id, deviceId: board.deviceId },
        { reason: quality.reasons[0] ?? "", reasons: quality.reasons.length },
        { to: [written.ownerId] },
      );
    }
  }

  // A board sample becomes a Sample of its slot, never a capture; its WAV leaves this bucket so erasure reaches every copy.
  private async keepSample(board: Board, name: CaptureName, payload: RecordPayload, note: CaptureArrival | null): Promise<void> {
    const file = note?.objectKey ? await this.bytesOf(note.objectKey) : null;
    await this.work.keep(board.deviceId, payload, file);
    if (note?.objectKey) {
      await this.minio.remove(CAPTURE_BUCKET, [note.objectKey]);
    }
    await this.db.captureArrival.deleteMany({ where: name });
    await this.ack(name);
  }

  private async bytesOf(objectKey: string): Promise<Buffer | null> {
    const stream = await this.minio.read(CAPTURE_BUCKET, objectKey);
    if (!stream) {
      return null;
    }
    const parts: Buffer[] = [];
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  }

  // A run that never had a clock (KEHOACH 10.5): a timed capture of the same run dates the rest through uptimeMs, a board
  // clock first; with none, the run sits just before the earliest timed capture of a later run, keeping its spacing.
  private async dateRuns(deviceId: string): Promise<void> {
    const loose = await this.db.capture.findMany({
      where: { deviceId, clock: { in: ["UNKNOWN", "RUN"] } },
      select: { id: true, boot: true, uptimeMs: true, clock: true, takenAt: true, listedAt: true, receivedAt: true },
    });
    for (const boot of new Set(loose.map((one) => one.boot))) {
      const run = loose.filter((one) => one.boot === boot);
      const anchor = await this.db.capture.findFirst({
        where: { deviceId, boot, clock: { in: ["BOARD", "RECEIVED"] }, takenAt: { not: null } },
        orderBy: [{ clock: "asc" }, { uptimeMs: "asc" }],
        select: { takenAt: true, uptimeMs: true },
      });
      if (anchor?.takenAt) {
        for (const one of run) {
          const at = new Date(anchor.takenAt.getTime() + Number(one.uptimeMs - anchor.uptimeMs));
          if (one.clock !== "RUN" || one.takenAt?.getTime() !== at.getTime()) {
            await this.db.capture.update({ where: { id: one.id }, data: { takenAt: at, clock: "RUN", listedAt: at } });
          }
        }
        continue;
      }
      const later = await this.db.capture.findFirst({
        where: { deviceId, boot: { gt: boot }, takenAt: { not: null } },
        orderBy: { takenAt: "asc" },
        select: { takenAt: true },
      });
      const last = run.reduce((most, one) => (one.uptimeMs > most ? one.uptimeMs : most), 0n);
      for (const one of run) {
        const at = later?.takenAt ? new Date(later.takenAt.getTime() - 1 - Number(last - one.uptimeMs)) : one.receivedAt;
        if (one.listedAt.getTime() !== at.getTime()) {
          await this.db.capture.update({ where: { id: one.id }, data: { listedAt: at } });
        }
      }
    }
  }

  /** The capture this call wrote, or gave a part or a board clock it lacked; null when it is already held as it is.
   *  @param image the arrived file, null for none to come, undefined for one still on its way; note alike */
  private write(
    name: CaptureName,
    payload: RecordPayload,
    receivedAt: Date,
    image: CaptureArrival | null | undefined,
    note: CaptureArrival | null | undefined,
  ): Promise<Written | null> {
    const { capture, detections, sensors, quality } = payload;
    const key = { ...name, uptimeMs: BigInt(capture.uptimeMs) };
    const time = takenAt(capture, receivedAt);
    return this.db.$transaction(async (tx) => {
      const held = await tx.capture.findUnique({ where: { deviceId_boot_captureSeq_uptimeMs: key } });
      if (held) {
        // The card fills in utcMs once the board learns the time, so a resend may carry a clock the first record lacked.
        const clock = held.clock !== "BOARD" && time.clock === "BOARD" && time.at ? { takenAt: time.at, clock: time.clock, listedAt: time.at } : {};
        // null over a size: the resend says the card lost the part, so nothing waits for it any more.
        const picture: Prisma.CaptureUpdateInput =
          held.imageKey !== null || held.imageBytes === 0 || image === undefined
            ? {}
            : image
              ? { imageKey: image.objectKey, imageSha256: image.sha256 }
              : { imageBytes: 0 };
        const sound: Prisma.CaptureUpdateInput =
          held.noteKey !== null || held.noteBytes === 0 || note === undefined ? {} : note ? { noteKey: note.objectKey, noteSha256: note.sha256 } : { noteBytes: 0 };
        const change = { ...clock, ...picture, ...sound };
        if (Object.keys(change).length === 0) {
          return null;
        }
        await tx.capture.update({ where: { id: held.id }, data: change });
        return { id: held.id, made: false, ownerId: held.ownerId, heard: "noteKey" in sound, takenAt: held.takenAt };
      }
      // The record's place is where the board was at the shutter (KEHOACH 3.20); older firmware sends gps only.
      const shot: { latE7?: number; lonE7?: number; placeAccuracyDm?: number } = sensors?.place?.hasFix
        ? { latE7: sensors.place.latE7, lonE7: sensors.place.lonE7, placeAccuracyDm: sensors.place.accuracyDm }
        : sensors?.gps.hasFix
          ? { latE7: sensors.gps.latE7, lonE7: sensors.gps.lonE7 }
          : {};
      // A stop's averaged place, when its track came first and places better, wins (KEHOACH 3.20).
      const stop = time.at ? await this.track.stopAt(name.deviceId, time.at, tx) : null;
      const fix =
        stop && (shot.placeAccuracyDm === undefined || stop.accuracyDm < shot.placeAccuracyDm)
          ? { latE7: stop.latE7, lonE7: stop.lonE7, placeAccuracyDm: stop.accuracyDm }
          : shot;
      const ownerId = await ownerAt(tx, name.deviceId, time.at ?? receivedAt);
      const { entry } = payload;
      const source = { deviceId: name.deviceId, boot: name.boot, ownerId, at: time.at ?? receivedAt };
      const vision = detections ? await visionAt(tx, name, capture) : null;
      const created = await tx.capture.create({
        data: {
          ...key,
          ownerId,
          ...(entry ? { entryId: await entryOf(tx, source, entry), step: entry.step, attempt: entry.attempt } : {}),
          mode: modeOf(capture.mode),
          takenAt: time.at,
          clock: time.clock,
          listedAt: time.at ?? receivedAt,
          late: capture.late,
          imageBytes: due(capture, "IMAGE"),
          imageKey: image?.objectKey ?? null,
          imageSha256: image?.sha256 ?? null,
          noteBytes: due(capture, "NOTE"),
          noteMs: capture.noteMs,
          noteDropped: capture.noteDropped,
          noteKey: note?.objectKey ?? null,
          noteSha256: note?.sha256 ?? null,
          width: detections?.width ?? null,
          height: detections?.height ?? null,
          detectMs: detections?.detectMs ?? null,
          visionVersion: vision,
          sensors: sensors ? (sensors as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          qualityOk: quality?.ok ?? null,
          quality: quality ? (quality as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          ...fix,
          receivedAt,
          detections: { create: (detections?.boxes ?? []).map((box) => ({ ...box })) },
        },
        select: { id: true, ownerId: true, takenAt: true, noteKey: true },
      });
      return { id: created.id, made: true, ownerId: created.ownerId, heard: created.noteKey !== null, takenAt: created.takenAt };
    });
  }
}
