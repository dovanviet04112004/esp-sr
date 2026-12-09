// GENERATED FILE - DO NOT EDIT.
// Source: contracts/vision.yaml
// Regenerate: python3 tools/gen_contracts.py

export const COMMAND_PHOTO = "chup_anh";
export const COMMAND_JOURNAL = "ghi_nhat_ki";
export const NOTE_MAX_S = 30.0;
export const SENSORS_REPORT_S = 10;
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
export const NAV_LOG_MAX_S = 7200;
/** The kind of a card file sent over up/file, from the flags of its chunks' header (KEHOACH 3.20). */
export const FILE_KINDS = {1: "NAV", 2: "TRACK"} as const;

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
