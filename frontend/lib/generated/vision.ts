// GENERATED FILE - DO NOT EDIT.
// Source: contracts/vision.yaml
// Regenerate: python3 tools/gen_contracts.py

export const COMMAND_PHOTO = "chup_anh";
export const COMMAND_JOURNAL = "ghi_nhat_ki";
export const NOTE_MAX_S = 30.0;
export const CLOCK_WINDOW_S = 600;
export const PREVIEW_HOLD_MS = 5000;
export const OUTBOX_CARD_FREE_MIN_PCT = 10;
export const CHUNK_MAGIC_U32 = 0x4d495253;
export const CHUNK_VERSION = 1;
export const CHUNK_HEADER_BYTES = 28;
export const CHUNK_PAYLOAD_BYTES = 16384;
export const CHUNK_FLAG_PREVIEW = 1;
export const CHUNK_FLAG_FULL = 2;
export const CHUNK_FLAG_LATE = 4;

/** The header at the start of every picture and note chunk, little-endian as the board writes it. */
export interface ChunkHeader {
  magic: number;
  version: number;
  index: number;
  count: number;
  flags: number;
  boot: number;
  seq: number;
  total_bytes: number;
  crc32: number;
}

/** Read a chunk's header; null when the chunk is shorter than one. */
export function readChunkHeader(bytes: Uint8Array): ChunkHeader | null {
  if (bytes.byteLength < CHUNK_HEADER_BYTES) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, CHUNK_HEADER_BYTES);
  return {
    magic: view.getUint32(0, true),
    version: view.getUint16(4, true),
    index: view.getUint16(6, true),
    count: view.getUint16(8, true),
    flags: view.getUint16(10, true),
    boot: view.getUint32(12, true),
    seq: view.getUint32(16, true),
    total_bytes: view.getUint32(20, true),
    crc32: view.getUint32(24, true),
  };
}

/** The bytes of a chunk's header, as readChunkHeader reads them back. */
export function writeChunkHeader(header: ChunkHeader): Uint8Array {
  const bytes = new Uint8Array(CHUNK_HEADER_BYTES);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, header.magic, true);
  view.setUint16(4, header.version, true);
  view.setUint16(6, header.index, true);
  view.setUint16(8, header.count, true);
  view.setUint16(10, header.flags, true);
  view.setUint32(12, header.boot, true);
  view.setUint32(16, header.seq, true);
  view.setUint32(20, header.total_bytes, true);
  view.setUint32(24, header.crc32, true);
  return bytes;
}
