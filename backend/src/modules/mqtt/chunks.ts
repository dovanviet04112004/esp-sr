import { crc32 } from "node:zlib";

import {
  CHUNK_FLAG_FULL,
  CHUNK_FLAG_PREVIEW,
  CHUNK_HEADER_BYTES,
  CHUNK_MAGIC_U32,
  CHUNK_VERSION,
  readChunkHeader,
  type ChunkHeader,
} from "../../common/generated/vision.js";

// Without a new chunk for this long a file is forgotten: past the 30 s esp-mqtt keeps one (KEHOACH 10.6).
const PARTS_KEPT_MS = 60_000;

/** A message on up/image, up/note or up/file that is not a chunk of contracts/vision.yaml; the message says why. */
export class ChunkError extends Error {}

export type FileTopic = "image" | "note" | "file";

/** The header and the data of one chunk, its crc32 checked. @throws ChunkError */
export function parseChunk(body: Buffer): { header: ChunkHeader; data: Buffer } {
  const header = readChunkHeader(body);
  if (!header) {
    throw new ChunkError(`${body.length} bytes is shorter than a header`);
  }
  const data = body.subarray(CHUNK_HEADER_BYTES);
  if (header.magic !== CHUNK_MAGIC_U32) {
    throw new ChunkError(`magic 0x${header.magic.toString(16).padStart(8, "0")}`);
  }
  if (header.version !== CHUNK_VERSION) {
    throw new ChunkError(`version ${header.version}`);
  }
  if (header.index >= header.count) {
    throw new ChunkError(`chunk ${header.index} of ${header.count}`);
  }
  if (crc32(data) !== header.crc32) {
    throw new ChunkError(`chunk ${header.index} fails its crc32`);
  }
  return { header, data };
}

/** Whether a chunk belongs to a file the api keeps: a full picture, a voice note or a card file, never a preview frame. */
export function kept(topic: FileTopic, header: ChunkHeader): boolean {
  // A card file's flags carry its kind, not the picture's bits (KEHOACH 3.20).
  if (topic === "file") {
    return true;
  }
  if (header.flags & CHUNK_FLAG_PREVIEW) {
    return false;
  }
  return topic === "note" || (header.flags & CHUNK_FLAG_FULL) !== 0;
}

interface Open {
  count: number;
  totalBytes: number;
  parts: Map<number, Buffer>;
  grownMs: number;
}

export interface Joined {
  /** Names the file until forget(): a file not yet handed on stays, so a chunk delivered again completes it again. */
  key: string;
  header: ChunkHeader;
  /** The whole file once every chunk is in, else null. */
  file: Buffer | null;
}

/** Joins each board's chunks into whole files, as srhost.vision's Assembler; a file whose chunks stop coming is forgotten,
 *  one that a slow link still feeds is not. */
export class ChunkJoiner {
  private readonly open = new Map<string, Open>();

  constructor(private readonly maxBytes: number) {}

  /** Add one chunk of a kept file. @throws ChunkError for a chunk that disagrees with the file it names */
  add(deviceId: string, topic: FileTopic, header: ChunkHeader, data: Buffer, nowMs = Date.now()): Joined {
    if (header.total_bytes > this.maxBytes) {
      throw new ChunkError(`${header.total_bytes} bytes is over ${this.maxBytes}`);
    }
    this.dropStale(nowMs);
    const key = [deviceId, topic, header.boot, header.seq, header.flags].join("/");
    let file = this.open.get(key);
    if (!file) {
      file = { count: header.count, totalBytes: header.total_bytes, parts: new Map(), grownMs: nowMs };
      this.open.set(key, file);
    }
    if (file.count !== header.count || file.totalBytes !== header.total_bytes) {
      throw new ChunkError(`chunk says ${header.count} chunks of ${header.total_bytes} bytes, its file ${file.count} of ${file.totalBytes}`);
    }
    file.parts.set(header.index, data);
    file.grownMs = nowMs;
    if (file.parts.size !== file.count) {
      return { key, header, file: null };
    }
    const whole = Buffer.concat(Array.from({ length: file.count }, (_, at) => file.parts.get(at) ?? Buffer.alloc(0)));
    if (whole.length !== file.totalBytes) {
      this.open.delete(key);
      throw new ChunkError(`${whole.length} bytes where the header says ${file.totalBytes}`);
    }
    return { key, header, file: whole };
  }

  forget(key: string): void {
    this.open.delete(key);
  }

  /** How many files are part way in; for the e2e suites. */
  get pending(): number {
    return this.open.size;
  }

  private dropStale(nowMs: number): void {
    for (const [key, file] of this.open) {
      if (nowMs - file.grownMs > PARTS_KEPT_MS) {
        this.open.delete(key);
      }
    }
  }
}
