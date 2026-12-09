// GENERATED FILE - DO NOT EDIT.
// Source: contracts/sensing.yaml
// Regenerate: python3 tools/gen_contracts.py

export const SENSORS_REPORT_S = 10;
export const NAV_LOG_MAX_S = 7200;
/** The kind of a card file sent over up/file, from the flags of its chunks' header (KEHOACH 3.20). */
export const FILE_KINDS = {1: "NAV", 2: "TRACK"} as const;

/** One field of a little-endian layout: where it sits and how wide it is. */
export interface LayoutField {
  name: string;
  type: "u8" | "u16" | "u32" | "u64" | "i16" | "i32";
  offset: number;
}

export const TRACK_HEADER: readonly LayoutField[] = [
  { name: "magic", type: "u32", offset: 0 },
  { name: "version", type: "u16", offset: 4 },
  { name: "header_bytes", type: "u16", offset: 6 },
  { name: "boot", type: "u32", offset: 8 },
  { name: "file_seq", type: "u32", offset: 12 },
  { name: "start_us", type: "u64", offset: 16 },
];
export const TRACK_RECORD: readonly LayoutField[] = [
  { name: "type", type: "u8", offset: 0 },
  { name: "flags", type: "u8", offset: 1 },
  { name: "bytes", type: "u16", offset: 2 },
];
export const TRACK_POINT: readonly LayoutField[] = [
  { name: "t_us", type: "u64", offset: 0 },
  { name: "utc_ms", type: "u64", offset: 8 },
  { name: "lat_e7", type: "i32", offset: 16 },
  { name: "lon_e7", type: "i32", offset: 20 },
  { name: "accuracy_dm", type: "u32", offset: 24 },
  { name: "alt_dm", type: "i32", offset: 28 },
  { name: "steps", type: "u32", offset: 32 },
  { name: "motion", type: "u8", offset: 36 },
  { name: "source", type: "u8", offset: 37 },
  { name: "flags", type: "u8", offset: 38 },
  { name: "pad", type: "u8", offset: 39 },
];
export const TRACK_STOP: readonly LayoutField[] = [
  { name: "start_utc_ms", type: "u64", offset: 0 },
  { name: "end_utc_ms", type: "u64", offset: 8 },
  { name: "lat_e7", type: "i32", offset: 16 },
  { name: "lon_e7", type: "i32", offset: 20 },
  { name: "accuracy_dm", type: "u32", offset: 24 },
  { name: "pad", type: "u32", offset: 28 },
];

export const TRACK_MAGIC_U32 = 0x4b545253;
export const TRACK_VERSION = 1;
export const TRACK_HEADER_BYTES = 24;
export const TRACK_RECORD_BYTES = 4;
export const TRACK_POINT_BYTES = 40;
export const TRACK_STOP_BYTES = 32;
export const TRACK_TYPES = {point: 1, stop: 2} as const;
export const TRACK_MOTIONS = ["STILL", "STAND", "WALK", "RUN", "RIDE", "MOVE"] as const;
export const TRACK_MOTION_LOST = 255;
export const TRACK_SOURCES = ["FUSED", "STEPS", "GPS"] as const;
export const TRACK_FLAG_MOVING = 1;
export const TRACK_FLAG_ALT = 2;
export const TRACK_LINK_POINTS = 10;

export interface TrackHeader {
  magic: number;
  version: number;
  header_bytes: number;
  boot: number;
  file_seq: number;
  start_us: number;
}

export interface TrackPointRecord {
  t_us: number;
  utc_ms: number;
  lat_e7: number;
  lon_e7: number;
  accuracy_dm: number;
  alt_dm: number;
  steps: number;
  motion: number;
  source: number;
  flags: number;
  pad: number;
}

export interface TrackStopRecord {
  start_utc_ms: number;
  end_utc_ms: number;
  lat_e7: number;
  lon_e7: number;
  accuracy_dm: number;
  pad: number;
}

/** One field read at offset; a u64 comes back as a number, exact below 2^53. */
function readField(view: DataView, offset: number, type: LayoutField["type"]): number {
  switch (type) {
    case "u8":
      return view.getUint8(offset);
    case "u16":
      return view.getUint16(offset, true);
    case "u32":
      return view.getUint32(offset, true);
    case "u64":
      return Number(view.getBigUint64(offset, true));
    case "i16":
      return view.getInt16(offset, true);
    case "i32":
      return view.getInt32(offset, true);
  }
}

/** A layout's fields read at offset, by name. */
export function readLayout(view: DataView, offset: number, layout: readonly LayoutField[]): Record<string, number> {
  return Object.fromEntries(layout.map((field) => [field.name, readField(view, offset + field.offset, field.type)]));
}

/** A layout's fields written at offset; a field values does not name stays as it is. */
export function writeLayout(view: DataView, offset: number, layout: readonly LayoutField[], values: Record<string, number>): void {
  for (const field of layout) {
    const value = values[field.name];
    if (value !== undefined) {
      writeField(view, offset + field.offset, field.type, value);
    }
  }
}

function writeField(view: DataView, offset: number, type: LayoutField["type"], value: number): void {
  switch (type) {
    case "u8":
      view.setUint8(offset, value);
      return;
    case "u16":
      view.setUint16(offset, value, true);
      return;
    case "u32":
      view.setUint32(offset, value, true);
      return;
    case "u64":
      view.setBigUint64(offset, BigInt(value), true);
      return;
    case "i16":
      view.setInt16(offset, value, true);
      return;
    case "i32":
      view.setInt32(offset, value, true);
      return;
  }
}

/** A TRK file's records; torn when its end cuts the last record short. */
export interface TrackFile {
  header: TrackHeader;
  points: TrackPointRecord[];
  stops: TrackStopRecord[];
  torn: boolean;
}

/** Read a TRK file (KEHOACH 3.20); null when its header is not this format's. Records of an unknown type or size are skipped. */
export function readTrack(bytes: Uint8Array): TrackFile | null {
  if (bytes.byteLength < TRACK_HEADER_BYTES) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = readLayout(view, 0, TRACK_HEADER) as unknown as TrackHeader;
  if (header.magic !== TRACK_MAGIC_U32 || header.version !== TRACK_VERSION || header.header_bytes < TRACK_HEADER_BYTES) {
    return null;
  }
  const points: TrackPointRecord[] = [];
  const stops: TrackStopRecord[] = [];
  let at = header.header_bytes;
  while (at + TRACK_RECORD_BYTES <= bytes.byteLength) {
    const record = readLayout(view, at, TRACK_RECORD);
    const body = at + TRACK_RECORD_BYTES;
    const size = record.bytes ?? 0;
    if (body + size > bytes.byteLength) {
      return { header, points, stops, torn: true };
    }
    if (record.type === TRACK_TYPES.point && size === TRACK_POINT_BYTES) {
      points.push(readLayout(view, body, TRACK_POINT) as unknown as TrackPointRecord);
    } else if (record.type === TRACK_TYPES.stop && size === TRACK_STOP_BYTES) {
      stops.push(readLayout(view, body, TRACK_STOP) as unknown as TrackStopRecord);
    }
    at = body + size;
  }
  return { header, points, stops, torn: at !== bytes.byteLength };
}
