// The one sample format the web keeps: 16 kHz, mono, 16-bit PCM, as recording/wav.ts writes it in the browser (KEHOACH 10.7).
const RATE_HZ = 16000;
const CHANNELS = 1;
const BITS = 16;
const PCM = 1;
const MS_PER_S = 1000;
const HEADER_BYTES = 12;
const CHUNK_HEAD_BYTES = 8;

export interface WavFacts {
  rateHz: number;
  channels: number;
  durationMs: number;
}

/** The facts of a WAV the web takes; throws WAV_INVALID for anything else, as a refusal code. */
export function readWav(file: Buffer): WavFacts {
  if (file.length < HEADER_BYTES || file.toString("ascii", 0, 4) !== "RIFF" || file.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("WAV_INVALID");
  }
  let format: { tag: number; channels: number; rate: number; bits: number } | null = null;
  let dataBytes = -1;
  for (let at = HEADER_BYTES; at + CHUNK_HEAD_BYTES <= file.length; ) {
    const id = file.toString("ascii", at, at + 4);
    const size = file.readUInt32LE(at + 4);
    const body = at + CHUNK_HEAD_BYTES;
    if (id === "fmt " && size >= 16 && body + 16 <= file.length) {
      format = { tag: file.readUInt16LE(body), channels: file.readUInt16LE(body + 2), rate: file.readUInt32LE(body + 4), bits: file.readUInt16LE(body + 14) };
    } else if (id === "data") {
      dataBytes = Math.min(size, file.length - body);
      break;
    }
    // Chunks are padded to an even size.
    at = body + size + (size % 2);
  }
  if (!format || dataBytes <= 0 || format.tag !== PCM || format.channels !== CHANNELS || format.rate !== RATE_HZ || format.bits !== BITS) {
    throw new Error("WAV_INVALID");
  }
  return { rateHz: RATE_HZ, channels: CHANNELS, durationMs: Math.round((dataBytes / (RATE_HZ * CHANNELS * (BITS / 8))) * MS_PER_S) };
}
