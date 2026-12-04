import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

import { BadRequestException } from "@nestjs/common";
import type { ReleaseKind } from "@prisma/client";

import { otaManifestSchema } from "../../common/generated/ota_manifest.js";
import type { CHIPS } from "../devices/dto/device.dto.js";

export type Chip = (typeof CHIPS)[number];

/** PROJECT_VER as firmware/CMakeLists.txt sets it: ordered, so a models image can name the firmware it needs. */
export const FIRMWARE_VERSION = /^\d+\.\d+\.\d+$/;

// esp_image_header_t, esp_image_segment_header_t and esp_app_desc_t of ESP-IDF's esp_app_format.h and esp_app_desc.h.
const APP_MAGIC = 0xe9;
const APP_HEADER_BYTES = 24;
const APP_CHIP_ID_AT = 12;
const APP_HASH_APPENDED_AT = 23;
const SEGMENT_HEADER_BYTES = 8;
const SEGMENTS_MAX = 16;
const APP_DESC_AT = APP_HEADER_BYTES + SEGMENT_HEADER_BYTES;
const APP_DESC_MAGIC = 0xabcd5432;
const APP_VERSION = { at: 0x30, bytes: 32 };
const APP_PROJECT = { at: 0x50, bytes: 32 };
const APP_TIME = { at: 0x70, bytes: 16 };
const APP_DATE = { at: 0x80, bytes: 16 };
const APP_IDF = { at: 0x90, bytes: 32 };
const APP_DESC_END = APP_IDF.at + APP_IDF.bytes;
const CHECKSUM_SEED = 0xef;
const CHECKSUM_ALIGN = 16;
// A Secure Boot V2 signature block opens the 4 KB sector after the image (KEHOACH 7.6).
const SIGNATURE_SECTOR = 4096;
const SIGNATURE_MAGIC = 0xe7;
// ESP_CHIP_ID_ESP32S3 and ESP_CHIP_ID_ESP32S31 of esp_app_format.h.
const CHIP_IDS: Record<Chip, number> = { esp32s3: 0x0009, esp32s31: 0x0020 };
const SHA256_BYTES = 32;

/** storage_model_header_t and storage_model_entry_t of sys_storage/include/storage_format.h (KEHOACH 6.3). */
export const MODELS_LAYOUT = {
  magic: 0x444d5253,
  headerBytes: 1024,
  maxEntries: 12,
  nameBytes: 16,
  inFlash: 1,
  kinds: { ESPDL: 1, NORM: 2, UNITS: 3, COHORT: 4, FRONT: 5, WEIGHTS: 6 },
} as const;
const MODELS_FORMAT_AT = 4;
const MODELS_COUNT_AT = 8;
const MODELS_GRID_AT = 12;
const MODELS_ENTRY_AT = 0x40;
const MODELS_ENTRY_BYTES = 64;
const ENTRY_OFFSET_AT = 16;
const ENTRY_SIZE_AT = 20;
const ENTRY_SHA_AT = 24;
const ENTRY_KIND_AT = 56;
const ENTRY_FLAGS_AT = 60;
const KIND_NAMES = new Map<number, string>(Object.entries(MODELS_LAYOUT.kinds).map(([name, code]) => [code, name]));

export interface FirmwareContents {
  projectName: string;
  idfVersion: string;
  builtAt: string;
  signed: boolean;
}

export interface ModelEntry {
  name: string;
  kind: string;
  sizeBytes: number;
  sha256: string;
  inFlash: boolean;
}

export interface ModelsContents {
  formatVer: number;
  gridHash: string;
  entries: ModelEntry[];
}

/** One of the two is set, by the release's kind; kept as it is in Release.contents. */
export interface ReleaseContents {
  firmware: FirmwareContents | null;
  models: ModelsContents | null;
}

export interface Inspected {
  version: string;
  sha256: string;
  sizeBytes: number;
  contents: ReleaseContents;
}

function refused(code: string): BadRequestException {
  return new BadRequestException(code);
}

function sha256Of(bytes: Buffer): Buffer {
  return createHash("sha256").update(bytes).digest();
}

function textAt(blob: Buffer, field: { at: number; bytes: number }): string {
  const raw = blob.subarray(field.at, field.at + field.bytes);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? field.bytes : end).toString("utf8");
}

function hex32(value: number): string {
  return value.toString(16).padStart(8, "0");
}

// The version a board is sent in down/ota must fit the manifest's own pattern.
function checkedVersion(version: string, shape?: RegExp): string {
  if (!otaManifestSchema.shape.version.safeParse(version).success || (shape && !shape.test(version))) {
    throw refused("RELEASE_VERSION_INVALID");
  }
  return version;
}

/** Where the app image ends: its segments, the checksum that closes them and the sha256 appended after. */
function appImageEnd(blob: Buffer): number {
  const segments = blob[1];
  if (segments === 0 || segments > SEGMENTS_MAX) {
    throw refused("RELEASE_IMAGE_CORRUPT");
  }
  let at = APP_HEADER_BYTES;
  let checksum = CHECKSUM_SEED;
  for (let segment = 0; segment < segments; segment += 1) {
    const data = at + SEGMENT_HEADER_BYTES;
    const end = data <= blob.length ? data + blob.readUInt32LE(at + 4) : Infinity;
    if (end > blob.length) {
      throw refused("RELEASE_IMAGE_CORRUPT");
    }
    for (let byte = data; byte < end; byte += 1) {
      checksum ^= blob[byte];
    }
    at = end;
  }
  // The checksum is the last byte of the 16-byte block the segments end in.
  const closed = (at + CHECKSUM_ALIGN) & ~(CHECKSUM_ALIGN - 1);
  if (closed > blob.length || blob[closed - 1] !== checksum) {
    throw refused("RELEASE_IMAGE_CORRUPT");
  }
  if (blob[APP_HASH_APPENDED_AT] !== 1) {
    return closed;
  }
  const appended = blob.subarray(closed, closed + SHA256_BYTES);
  if (appended.length !== SHA256_BYTES || !appended.equals(sha256Of(blob.subarray(0, closed)))) {
    throw refused("RELEASE_IMAGE_CORRUPT");
  }
  return closed + SHA256_BYTES;
}

function firmwareOf(blob: Buffer, chip: Chip): Omit<Inspected, "sha256" | "sizeBytes"> {
  if (blob.length < APP_DESC_END || blob[0] !== APP_MAGIC || blob.readUInt32LE(APP_DESC_AT) !== APP_DESC_MAGIC) {
    throw refused("RELEASE_NOT_APP_IMAGE");
  }
  if (blob.readUInt16LE(APP_CHIP_ID_AT) !== CHIP_IDS[chip]) {
    throw refused("RELEASE_WRONG_CHIP");
  }
  const end = appImageEnd(blob);
  const signatureAt = Math.ceil(end / SIGNATURE_SECTOR) * SIGNATURE_SECTOR;
  return {
    version: checkedVersion(textAt(blob, APP_VERSION), FIRMWARE_VERSION),
    contents: {
      firmware: {
        projectName: textAt(blob, APP_PROJECT),
        idfVersion: textAt(blob, APP_IDF),
        builtAt: `${textAt(blob, APP_DATE)} ${textAt(blob, APP_TIME)}`.replace(/\s+/g, " ").trim(),
        signed: blob[signatureAt] === SIGNATURE_MAGIC,
      },
      models: null,
    },
  };
}

function entryAt(blob: Buffer, index: number): ModelEntry {
  const at = MODELS_ENTRY_AT + index * MODELS_ENTRY_BYTES;
  const offset = blob.readUInt32LE(at + ENTRY_OFFSET_AT);
  const sizeBytes = blob.readUInt32LE(at + ENTRY_SIZE_AT);
  const sha256 = blob.subarray(at + ENTRY_SHA_AT, at + ENTRY_SHA_AT + SHA256_BYTES);
  if (offset < MODELS_LAYOUT.headerBytes || offset + sizeBytes > blob.length) {
    throw refused("RELEASE_IMAGE_CORRUPT");
  }
  // A cut or altered entry would load as a missing model, with no older image to fall back on (KEHOACH 7.6).
  if (!sha256.equals(sha256Of(blob.subarray(offset, offset + sizeBytes)))) {
    throw refused("RELEASE_IMAGE_CORRUPT");
  }
  const kind = blob.readUInt32LE(at + ENTRY_KIND_AT);
  return {
    name: textAt(blob, { at, bytes: MODELS_LAYOUT.nameBytes }),
    kind: KIND_NAMES.get(kind) ?? `KIND_${kind}`,
    sizeBytes,
    sha256: sha256.toString("hex"),
    inFlash: (blob.readUInt32LE(at + ENTRY_FLAGS_AT) & MODELS_LAYOUT.inFlash) !== 0,
  };
}

function modelsOf(blob: Buffer): Omit<Inspected, "sha256" | "sizeBytes"> {
  if (blob.length < MODELS_LAYOUT.headerBytes || blob.readUInt32LE(0) !== MODELS_LAYOUT.magic) {
    throw refused("RELEASE_NOT_MODELS_IMAGE");
  }
  const count = blob.readUInt32LE(MODELS_COUNT_AT);
  if (count === 0 || count > MODELS_LAYOUT.maxEntries) {
    throw refused("RELEASE_IMAGE_CORRUPT");
  }
  const header = blob.subarray(0, MODELS_LAYOUT.headerBytes);
  return {
    // The header holds every entry's sha256 and threshold, so its crc32 names the whole image (KEHOACH 10.10).
    version: checkedVersion(`img-${hex32(crc32(header))}`),
    contents: {
      firmware: null,
      models: {
        formatVer: blob.readUInt32LE(MODELS_FORMAT_AT),
        gridHash: `0x${hex32(blob.readUInt32LE(MODELS_GRID_AT))}`,
        entries: Array.from({ length: count }, (_, index) => entryAt(blob, index)),
      },
    },
  };
}

/** What a file says it is, checked against the kind and chip its sender declared; a refusal names the first fault. */
export function inspect(kind: ReleaseKind, chip: Chip, blob: Buffer): Inspected {
  const read = kind === "FIRMWARE" ? firmwareOf(blob, chip) : modelsOf(blob);
  return { ...read, sha256: sha256Of(blob).toString("hex"), sizeBytes: blob.length };
}
