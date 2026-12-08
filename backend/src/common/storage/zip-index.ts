import type { Readable } from "node:stream";
import { createInflateRaw, inflateRawSync } from "node:zlib";

import type { MinioService } from "./minio.service.js";

// Record signatures and layouts of PKWARE's APPNOTE 6.3.10, sections 4.3.7, 4.3.12, 4.3.14, 4.3.15, 4.3.16, 4.5.3.
const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const END_SIG = 0x06054b50;
const ZIP64_END_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const LOCAL_BYTES = 30;
const CENTRAL_BYTES = 46;
const END_BYTES = 22;
const ZIP64_END_BYTES = 56;
const ZIP64_LOCATOR_BYTES = 20;
const COMMENT_MAX = 0xffff;
const SHORT_FULL = 0xffff;
const LONG_FULL = 0xffffffff;
const ZIP64_EXTRA = 0x0001;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const STORED = 0;
const DEFLATED = 8;
const HOST_UNIX = 3;
const MODE_TYPE = 0o170000;
const MODE_LINK = 0o120000;
const ATTR_SHIFT = 16;
const HOST_SHIFT = 8;
const WINDOWS_DRIVE = /^[A-Za-z]:/;

/** One member of a zip as its central directory lists it. */
export interface ZipEntry {
  name: string;
  method: number;
  compressedBytes: number;
  sizeBytes: number;
  localOffset: number;
  encrypted: boolean;
  link: boolean;
  directory: boolean;
}

/** The object is not a zip this reader takes: no end record, a split archive, or a directory that does not add up. */
export class NotZipError extends Error {}

async function bytesAt(minio: MinioService, bucket: string, key: string, offset: number, length: number): Promise<Buffer> {
  const stream: Readable | null = await minio.read(bucket, key, offset, length);
  if (!stream) {
    throw new NotZipError(`${bucket}/${key} is not there`);
  }
  const parts: Buffer[] = [];
  for await (const part of stream as AsyncIterable<Buffer>) {
    parts.push(part);
  }
  const held = Buffer.concat(parts);
  if (held.length !== length) {
    throw new NotZipError(`${key} ends at ${offset + held.length}, ${length} bytes asked from ${offset}`);
  }
  return held;
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new NotZipError("a zip64 field past 2^53");
  }
  return Number(value);
}

// The end record is the last END_SIG whose comment length runs exactly to the object's end.
function endRecordIn(tail: Buffer): number {
  for (let at = tail.length - END_BYTES; at >= 0; at -= 1) {
    if (tail.readUInt32LE(at) === END_SIG && tail.readUInt16LE(at + END_BYTES - 2) === tail.length - at - END_BYTES) {
      return at;
    }
  }
  throw new NotZipError("no end of central directory record");
}

interface Directory {
  entries: number;
  offset: number;
  bytes: number;
}

async function directoryOf(minio: MinioService, bucket: string, key: string, objectBytes: number): Promise<Directory> {
  const tailStart = Math.max(0, objectBytes - END_BYTES - COMMENT_MAX);
  const tail = await bytesAt(minio, bucket, key, tailStart, objectBytes - tailStart);
  const end = endRecordIn(tail);
  if (tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 6) !== 0) {
    throw new NotZipError("a split archive");
  }
  const entries = tail.readUInt16LE(end + 10);
  const bytes = tail.readUInt32LE(end + 12);
  const offset = tail.readUInt32LE(end + 16);
  if (entries !== SHORT_FULL && bytes !== LONG_FULL && offset !== LONG_FULL) {
    return { entries, offset, bytes };
  }
  const locator = end - ZIP64_LOCATOR_BYTES;
  if (locator < 0 || tail.readUInt32LE(locator) !== ZIP64_LOCATOR_SIG) {
    throw new NotZipError("a zip64 field with no zip64 locator");
  }
  const zip64At = safeNumber(tail.readBigUInt64LE(locator + 8));
  const zip64 = await bytesAt(minio, bucket, key, zip64At, ZIP64_END_BYTES);
  if (zip64.readUInt32LE(0) !== ZIP64_END_SIG) {
    throw new NotZipError("no zip64 end record where its locator points");
  }
  return {
    entries: safeNumber(zip64.readBigUInt64LE(32)),
    bytes: safeNumber(zip64.readBigUInt64LE(40)),
    offset: safeNumber(zip64.readBigUInt64LE(48)),
  };
}

// The zip64 extra field holds, in this order, only the fields whose 32-bit slot is full.
function widened(extra: Buffer, sizeBytes: number, compressedBytes: number, localOffset: number): [number, number, number] {
  let at = 0;
  while (at + 4 <= extra.length) {
    const id = extra.readUInt16LE(at);
    const length = extra.readUInt16LE(at + 2);
    if (id === ZIP64_EXTRA) {
      let field = at + 4;
      const next = (): number => {
        if (field + 8 > at + 4 + length) {
          throw new NotZipError("a zip64 extra field shorter than its full slots");
        }
        const value = safeNumber(extra.readBigUInt64LE(field));
        field += 8;
        return value;
      };
      const size = sizeBytes === LONG_FULL ? next() : sizeBytes;
      const compressed = compressedBytes === LONG_FULL ? next() : compressedBytes;
      const offset = localOffset === LONG_FULL ? next() : localOffset;
      return [size, compressed, offset];
    }
    at += 4 + length;
  }
  if (sizeBytes === LONG_FULL || compressedBytes === LONG_FULL || localOffset === LONG_FULL) {
    throw new NotZipError("a full 32-bit field with no zip64 extra field");
  }
  return [sizeBytes, compressedBytes, localOffset];
}

/** The central directory of a zip kept in MinIO, read by byte ranges, zip64 included, nothing inflated (KEHOACH 10.9).
 *  @ctx any | awaits MinIO | holds the whole directory in memory, so directoryMaxBytes bounds it
 *  @throws NotZipError when the object is no zip this reader takes, or its directory passes directoryMaxBytes
 */
export async function zipIndex(minio: MinioService, bucket: string, key: string, objectBytes: number, directoryMaxBytes: number): Promise<ZipEntry[]> {
  if (objectBytes < END_BYTES) {
    throw new NotZipError("shorter than an end record");
  }
  const directory = await directoryOf(minio, bucket, key, objectBytes);
  if (directory.bytes > directoryMaxBytes || directory.offset + directory.bytes > objectBytes) {
    throw new NotZipError("a central directory past its bound or past the object's end");
  }
  const held = await bytesAt(minio, bucket, key, directory.offset, directory.bytes);
  const entries: ZipEntry[] = [];
  let at = 0;
  while (entries.length < directory.entries) {
    if (at + CENTRAL_BYTES > held.length || held.readUInt32LE(at) !== CENTRAL_SIG) {
      throw new NotZipError(`central directory record ${entries.length} is not where the one before ends`);
    }
    const madeBy = held.readUInt16LE(at + 4);
    const flags = held.readUInt16LE(at + 8);
    const nameBytes = held.readUInt16LE(at + 28);
    const extraBytes = held.readUInt16LE(at + 30);
    const commentBytes = held.readUInt16LE(at + 32);
    const mode = held.readUInt32LE(at + 38) >>> ATTR_SHIFT;
    const nameAt = at + CENTRAL_BYTES;
    const raw = held.subarray(nameAt, nameAt + nameBytes);
    const name = raw.toString(flags & FLAG_UTF8 ? "utf8" : "latin1");
    const [sizeBytes, compressedBytes, localOffset] = widened(
      held.subarray(nameAt + nameBytes, nameAt + nameBytes + extraBytes),
      held.readUInt32LE(at + 24),
      held.readUInt32LE(at + 20),
      held.readUInt32LE(at + 42),
    );
    entries.push({
      name,
      method: held.readUInt16LE(at + 10),
      compressedBytes,
      sizeBytes,
      localOffset,
      encrypted: (flags & FLAG_ENCRYPTED) !== 0,
      link: madeBy >> HOST_SHIFT === HOST_UNIX && (mode & MODE_TYPE) === MODE_LINK,
      directory: name.endsWith("/"),
    });
    at = nameAt + nameBytes + extraBytes + commentBytes;
  }
  return entries;
}

/** The bytes of one small member, inflated when it is deflated.
 *  @ctx any | awaits MinIO | maxBytes bounds both what is read and what inflating may produce
 *  @throws NotZipError when the member is larger than maxBytes, packed another way, or its local header is not there
 */
export async function zipEntryBytes(minio: MinioService, bucket: string, key: string, entry: ZipEntry, maxBytes: number): Promise<Buffer> {
  if (entry.sizeBytes > maxBytes || entry.compressedBytes > maxBytes) {
    throw new NotZipError(`${entry.name} is larger than ${maxBytes} bytes`);
  }
  const local = await bytesAt(minio, bucket, key, entry.localOffset, LOCAL_BYTES);
  if (local.readUInt32LE(0) !== LOCAL_SIG) {
    throw new NotZipError(`no local header for ${entry.name}`);
  }
  const dataAt = entry.localOffset + LOCAL_BYTES + local.readUInt16LE(26) + local.readUInt16LE(28);
  const packed = entry.compressedBytes === 0 ? Buffer.alloc(0) : await bytesAt(minio, bucket, key, dataAt, entry.compressedBytes);
  if (entry.method === STORED) {
    return packed;
  }
  if (entry.method === DEFLATED) {
    try {
      return inflateRawSync(packed, { maxOutputLength: maxBytes });
    } catch (error) {
      throw new NotZipError(`${entry.name} does not inflate within ${maxBytes} bytes: ${(error as Error).message}`);
    }
  }
  throw new NotZipError(`${entry.name} is packed with method ${entry.method}`);
}

/** The last tailBytes of one member, inflated when it is deflated, never holding more than that (KEHOACH 10.9).
 *  @ctx any | awaits MinIO | a deflated member streams through inflate once, its head dropped as it goes
 *  @throws NotZipError when the local header is not there, the member is packed another way or inflates past its size
 */
export async function zipEntryTail(minio: MinioService, bucket: string, key: string, entry: ZipEntry, tailBytes: number): Promise<Buffer> {
  const local = await bytesAt(minio, bucket, key, entry.localOffset, LOCAL_BYTES);
  if (local.readUInt32LE(0) !== LOCAL_SIG) {
    throw new NotZipError(`no local header for ${entry.name}`);
  }
  const dataAt = entry.localOffset + LOCAL_BYTES + local.readUInt16LE(26) + local.readUInt16LE(28);
  if (entry.compressedBytes === 0) {
    return Buffer.alloc(0);
  }
  if (entry.method === STORED) {
    const skipped = Math.max(0, entry.compressedBytes - tailBytes);
    return bytesAt(minio, bucket, key, dataAt + skipped, entry.compressedBytes - skipped);
  }
  if (entry.method !== DEFLATED) {
    throw new NotZipError(`${entry.name} is packed with method ${entry.method}`);
  }
  const packed = await minio.read(bucket, key, dataAt, entry.compressedBytes);
  if (!packed) {
    throw new NotZipError(`${bucket}/${key} is not there`);
  }
  const inflated = packed.pipe(createInflateRaw());
  packed.on("error", (error) => inflated.destroy(error));
  const held: Buffer[] = [];
  let heldBytes = 0;
  let total = 0;
  try {
    for await (const part of inflated as AsyncIterable<Buffer>) {
      total += part.length;
      if (total > entry.sizeBytes) {
        throw new NotZipError(`${entry.name} inflates past its ${entry.sizeBytes} bytes`);
      }
      held.push(part);
      heldBytes += part.length;
      while (held.length > 1 && heldBytes - (held[0]?.length ?? 0) >= tailBytes) {
        heldBytes -= held.shift()?.length ?? 0;
      }
    }
  } catch (error) {
    inflated.destroy();
    throw error instanceof NotZipError ? error : new NotZipError(`${entry.name} does not inflate: ${(error as Error).message}`);
  }
  const whole = Buffer.concat(held);
  return whole.subarray(Math.max(0, whole.length - tailBytes));
}

/** Whether a member could land outside the folder it is unpacked in, hides behind a link or a password, or whether all
 *  of them inflate past maxUnpackedBytes; such a zip is never unpacked (KEHOACH 10.9). */
export function unsafeEntries(entries: ZipEntry[], maxUnpackedBytes: number): boolean {
  let unpacked = 0;
  for (const entry of entries) {
    const name = entry.name;
    if (name.startsWith("/") || WINDOWS_DRIVE.test(name) || name.includes("\\") || name.split("/").includes("..") || entry.link || entry.encrypted) {
      return true;
    }
    unpacked += entry.sizeBytes;
  }
  return unpacked > maxUnpackedBytes;
}
