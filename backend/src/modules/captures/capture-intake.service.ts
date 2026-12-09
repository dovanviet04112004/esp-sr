import { createHash } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { Prisma, type CaptureArrival, type CaptureClock, type CaptureMode, type Device } from "@prisma/client";

import type { RecordPayload } from "../../common/generated/record.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { PrismaService } from "../../database/prisma.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { BOARD_EVENT, type BoardFile, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { BoardWorkService } from "../recording/board-work.service.js";
import { TrackService } from "../sensors/track.service.js";

// The bucket deploy/minio/init.sh makes for board C's pictures and voice notes (KEHOACH 10.6).
export const CAPTURE_BUCKET = "captures";
/** The bus event a newly stored capture with a voice note travels on, carrying its id, for the transcribe queue. */
export const NOTE_STORED = "capture.note_stored";
// A handler that throws reaches the bridge, which retries the message rather than lose it (KEHOACH 10.6).
const LOUD = { suppressErrors: false } as const;
const SUFFIX = { IMAGE: "jpg", NOTE: "wav" } as const;

type FileKind = keyof typeof SUFFIX;
type Board = Pick<Device, "deviceId" | "ownerId">;
type CaptureName = { deviceId: string; boot: bigint; captureSeq: bigint };
type Capture = RecordPayload["capture"];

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

/** Every picture runs detect, so a DETECT that firmware left on its card is a PHOTO (KEHOACH 10.6). */
export function modeOf(mode: Capture["mode"]): CaptureMode {
  return mode === "JOURNAL" ? "JOURNAL" : "PHOTO";
}

/** The deviceIds a record names, at its top and in each part, as srhost.mqtt_rx reads them. */
function named(payload: RecordPayload): string[] {
  return [payload.capture.deviceId, payload.detections?.deviceId, payload.sensors?.deviceId].filter((one): one is string => one !== undefined);
}

/** Board C's captures in from the bridge: whole files into the captures bucket, records into Capture rows, and down/ack
 *  once a capture's every part is kept (KEHOACH 10.6); a SAMPLE record goes to its take instead (KEHOACH 10.7). One
 *  board's messages come here one at a time.
 */
@Injectable()
export class CaptureIntake {
  private readonly log = new Logger(CaptureIntake.name);

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly mqtt: MqttService,
    private readonly bus: EventEmitter2,
    private readonly work: BoardWorkService,
    private readonly notices: NotificationsService,
    private readonly track: TrackService,
  ) {}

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
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    // Keyed by content, so a name handed out again after a lost NVS never overwrites an older capture's file.
    const objectKey = `${board.deviceId}/${sha256}.${SUFFIX[kind]}`;
    await this.minio.store(CAPTURE_BUCKET, objectKey, bytes);
    const name: CaptureName = { deviceId: board.deviceId, boot: BigInt(boot), captureSeq: BigInt(seq) };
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

  // A record is acked each time it comes, a resend too, since the board drops its pending mark only on an ack; a file
  // acks only the record it completes, as srhost.vision does.
  private async settle(board: Board, name: CaptureName, by: "record" | "file"): Promise<void> {
    const arrivals = await this.db.captureArrival.findMany({ where: name });
    const record = arrivals.find((one) => one.kind === "RECORD");
    if (!record?.record || record.uptimeMs === null) {
      return;
    }
    const payload = record.record as unknown as RecordPayload;
    if (by === "file" && (await this.db.capture.count({ where: { ...name, uptimeMs: record.uptimeMs } })) > 0) {
      return;
    }
    const partOf = (kind: FileKind, bytes: number): CaptureArrival | null | undefined =>
      bytes === 0 ? null : arrivals.find((one) => one.kind === kind && one.bytes === bytes);
    const image = partOf("IMAGE", payload.capture.imageBytes);
    const note = partOf("NOTE", payload.capture.noteBytes);
    if (image === undefined || note === undefined) {
      return;
    }
    if (payload.capture.mode === "SAMPLE") {
      await this.keepSample(board, name, payload, note);
      return;
    }
    const written = await this.write(name, payload, record.receivedAt, image, note);
    if (written) {
      await this.dateRuns(board.deviceId);
    }
    await this.mqtt.send("ack", board.deviceId, { boot: payload.capture.boot, captureSeq: payload.capture.captureSeq });
    if (written && note) {
      this.bus.emit(NOTE_STORED, written.id);
    }
    if (written?.made && payload.quality && !payload.quality.ok && !payload.capture.late && written.ownerId) {
      // Told to whoever took it: a picture sent late from the card is past taking again (KEHOACH 10.11).
      await this.notices.raise(
        "CAPTURE_RETAKE",
        { type: "CAPTURE", id: written.id, deviceId: board.deviceId },
        { reason: payload.quality.reasons[0] ?? "", reasons: payload.quality.reasons.length },
        { to: [written.ownerId] },
      );
    }
    if (written) {
      this.bus.emit(BOARD_FEED, {
        feed: "capture",
        deviceId: board.deviceId,
        ownerId: written.ownerId,
        active: true,
        body: { id: written.id },
      } satisfies BoardFeed);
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
    await this.mqtt.send("ack", board.deviceId, { boot: payload.capture.boot, captureSeq: payload.capture.captureSeq });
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

  /** The capture this call wrote, or improved with a board clock; null when it is already held as it is. */
  private write(
    name: CaptureName,
    payload: RecordPayload,
    receivedAt: Date,
    image: CaptureArrival | null,
    note: CaptureArrival | null,
  ): Promise<{ id: string; made: boolean; ownerId: string | null } | null> {
    const { capture, detections, sensors, quality } = payload;
    const key = { ...name, uptimeMs: BigInt(capture.uptimeMs) };
    const time = takenAt(capture, receivedAt);
    return this.db.$transaction(async (tx) => {
      const held = await tx.capture.findUnique({ where: { deviceId_boot_captureSeq_uptimeMs: key }, select: { id: true, clock: true, ownerId: true } });
      if (held) {
        // The card fills in utcMs once the board learns the time, so a resend may carry a clock the first record lacked.
        if (held.clock === "BOARD" || time.clock !== "BOARD" || !time.at) {
          return null;
        }
        await tx.capture.update({ where: { id: held.id }, data: { takenAt: time.at, clock: time.clock, listedAt: time.at } });
        return { id: held.id, made: false, ownerId: held.ownerId };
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
      // A capture sent late from the card goes to whoever owned the board when it was taken (KEHOACH 10.7); a board
      // never handed over has had its owner all along.
      const owned =
        (await tx.deviceOwnership.findFirst({
          where: { deviceId: name.deviceId, since: { lte: time.at ?? receivedAt } },
          orderBy: { since: "desc" },
          select: { ownerId: true },
        })) ??
        ((await tx.deviceOwnership.count({ where: { deviceId: name.deviceId } })) === 0
          ? await tx.device.findUnique({ where: { deviceId: name.deviceId }, select: { ownerId: true } })
          : null);
      const vision = detections ? await visionAt(tx, name, capture) : null;
      const created = await tx.capture.create({
        data: {
          ...key,
          ownerId: owned?.ownerId ?? null,
          mode: modeOf(capture.mode),
          takenAt: time.at,
          clock: time.clock,
          listedAt: time.at ?? receivedAt,
          late: capture.late,
          imageBytes: capture.imageBytes,
          imageKey: image?.objectKey ?? null,
          imageSha256: image?.sha256 ?? null,
          noteBytes: capture.noteBytes,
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
        select: { id: true, ownerId: true },
      });
      return { id: created.id, made: true, ownerId: created.ownerId };
    });
  }
}
