import { createHash } from "node:crypto";
import type { Readable } from "node:stream";

import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import type { BoardFileKind } from "@prisma/client";

import { countedTo, nextCursor, resumeAfter } from "../../common/dto/cursor.dto.js";
import { FILE_KINDS } from "../../common/generated/sensing.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import { PrismaService } from "../../database/prisma.service.js";
import { BOARD_EVENT, type BoardFile, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { TrackService } from "../sensors/track.service.js";
import type { BoardFilesPageView, BoardFilesQueryDto, BoardFileView } from "./dto/board-file.dto.js";

export const BOARD_FILE_BUCKET = "boardfiles";
const LOUD = { suppressErrors: false } as const;
const SEQ_DIGITS = 6;
const SHA_IN_KEY = 12;
const EXTENSION: Record<BoardFileKind, string> = { NAV: "nav", TRACK: "trk" };

export interface BoardFileMedia {
  stream: Readable;
  bytes: number;
  name: string;
  keepS: number;
  sha256: string;
}

function kindOf(flags: number): BoardFileKind | null {
  return (FILE_KINDS as Record<number, BoardFileKind | undefined>)[flags] ?? null;
}

/** Closed card files from the boards (KEHOACH 3.20): each kept whole in the boardfiles bucket under its own content, one
 *  BoardFile row, then down/ack with its kind and fileSeq so the board drops its pending mark.
 */
@Injectable()
export class BoardFilesService {
  private readonly log = new Logger(BoardFilesService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly mqtt: MqttService,
    private readonly links: SignedLinks,
    private readonly track: TrackService,
  ) {}

  // Only a board taken into the registry keeps files; another's stay on its card, unacked (KEHOACH 10.6).
  @OnEvent(BOARD_EVENT.file, LOUD)
  async onFile(message: BoardMessage<BoardFile>): Promise<void> {
    const { boot, seq, flags, bytes } = message.payload;
    const kind = kindOf(flags);
    if (!kind) {
      this.log.warn(`file from ${message.deviceId} of kind ${flags}: refused`);
      return;
    }
    const board = await this.db.device.findFirst({ where: { deviceId: message.deviceId, status: "ACTIVE" }, select: { deviceId: true, ownerId: true } });
    if (!board) {
      return;
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    // Keyed by content as well, so a name handed out again after a lost NVS never overwrites an older file.
    const objectKey = `${board.deviceId}/${kind}/B${boot}_${String(seq).padStart(SEQ_DIGITS, "0")}_${sha256.slice(0, SHA_IN_KEY)}.${EXTENSION[kind]}`;
    await this.minio.store(BOARD_FILE_BUCKET, objectKey, bytes);
    await this.db.boardFile.upsert({
      where: { deviceId_sha256: { deviceId: board.deviceId, sha256 } },
      create: {
        deviceId: board.deviceId,
        ownerId: board.ownerId,
        boot: BigInt(boot),
        fileSeq: BigInt(seq),
        kind,
        bytes: bytes.length,
        sha256,
        objectKey,
        receivedAt: message.receivedAt,
      },
      update: {},
    });
    // A track file's records go into TrackPoint before the ack, so a failure leaves it on the card to come again.
    if (kind === "TRACK") {
      const kept = await this.track.ingest(board, bytes);
      this.log.log(
        kept
          ? `TRACK B${boot}/${seq} of ${board.deviceId}: ${kept.points} points, ${kept.stops} stops, ${kept.refused} refused, ${kept.placed} captures placed`
          : `TRACK B${boot}/${seq} of ${board.deviceId} is not a track file`,
      );
    }
    await this.mqtt.send("ack", board.deviceId, { boot, kind, fileSeq: seq });
    this.log.log(`${kind} B${boot}/${seq} of ${board.deviceId} kept: ${bytes.length} B`);
  }

  /** A board's files, newest first, a page at a time. @throws NotFoundException DEVICE_NOT_FOUND */
  async list(deviceId: string, query: BoardFilesQueryDto): Promise<BoardFilesPageView> {
    if ((await this.db.device.count({ where: { deviceId } })) === 0) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const where = { deviceId, ...(query.kind ? { kind: query.kind } : {}) };
    const [found, rows] = await Promise.all([
      this.db.boardFile.count({ where }),
      this.db.boardFile.findMany({
        where: { ...where, ...resumeAfter("receivedAt", "desc", query.cursor) },
        orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
        take: query.take + 1,
      }),
    ]);
    const next = nextCursor(rows, query.take, (row) => row.receivedAt);
    return {
      rows: rows.slice(0, query.take).map((row) => this.view(row)),
      ...countedTo(found),
      ...(next ? { next } : {}),
    };
  }

  /** One file's bytes, through its signed link. @throws NotFoundException BOARD_FILE_NOT_FOUND for a bad or old link */
  async open(id: string, exp: string, sig: string): Promise<BoardFileMedia> {
    const keepS = this.links.secondsLeft(this.pathOf(id), Number(exp), sig);
    const row = keepS > 0 ? await this.db.boardFile.findUnique({ where: { id } }) : null;
    const stream = row ? await this.minio.read(BOARD_FILE_BUCKET, row.objectKey) : null;
    if (!row || !stream) {
      throw new NotFoundException("BOARD_FILE_NOT_FOUND");
    }
    const name = `${row.deviceId}_B${row.boot}_${String(row.fileSeq).padStart(SEQ_DIGITS, "0")}.${EXTENSION[row.kind]}`;
    return { stream, bytes: row.bytes, name, keepS, sha256: row.sha256 };
  }

  private pathOf(id: string): string {
    return `/api/board-files/${id}/content`;
  }

  private view(row: { id: string; kind: BoardFileKind; boot: bigint; fileSeq: bigint; bytes: number; receivedAt: Date }): BoardFileView {
    return {
      id: row.id,
      kind: row.kind,
      boot: Number(row.boot),
      fileSeq: Number(row.fileSeq),
      bytes: row.bytes,
      receivedAt: row.receivedAt.toISOString(),
      link: this.links.sign(this.pathOf(row.id)),
    };
  }
}
