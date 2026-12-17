import { CLIP_MAX_BYTES } from "../../common/generated/journal.js";

const CLIP_HZ = 16000;
const PCM = 1;
const MONO = 1;
const BITS = 16;
const RIFF_BYTES = 12;
const FMT_BYTES = 16;
const CHUNK_HEAD = 8;
const CLIP_BYTES_PER_S = (CLIP_HZ * BITS) / 8;

/** The header of every clip: RIFF, a 16-byte PCM fmt chunk, then data, the only one svc_speak reads. */
export const WAV_HEADER_BYTES = RIFF_BYTES + CHUNK_HEAD + FMT_BYTES + CHUNK_HEAD;
export const WAV = "audio/wav";

/** Whether a file is a clip a board plays: that header, 16 kHz, mono, 16 bit, and samples to its end. */
export function playableClip(file: Buffer): boolean {
  if (file.length <= WAV_HEADER_BYTES || file.length > CLIP_MAX_BYTES) {
    return false;
  }
  const fmt = RIFF_BYTES + CHUNK_HEAD;
  const data = fmt + FMT_BYTES;
  return (
    file.toString("ascii", 0, 4) === "RIFF" &&
    file.toString("ascii", 8, 16) === "WAVEfmt " &&
    file.readUInt32LE(RIFF_BYTES + 4) === FMT_BYTES &&
    file.readUInt16LE(fmt) === PCM &&
    file.readUInt16LE(fmt + 2) === MONO &&
    file.readUInt32LE(fmt + 4) === CLIP_HZ &&
    file.readUInt16LE(fmt + 14) === BITS &&
    file.toString("ascii", data, data + 4) === "data" &&
    file.readUInt32LE(data + 4) === file.length - WAV_HEADER_BYTES
  );
}

/** How long a clip of this many bytes lasts, in seconds to two places. */
export function clipSeconds(bytes: number): number {
  return Math.round(((bytes - WAV_HEADER_BYTES) / CLIP_BYTES_PER_S) * 100) / 100;
}
