import type { Readable } from "node:stream";

import { storedZip, type ZipMember } from "../../common/storage/zip-write.js";
import { toneWav } from "../recording/wav.js";

/** The forms a sample zip shows, one each (KEHOACH 10.9); parquet has none. */
export const SAMPLE_LAYOUTS = ["tsv", "hf", "pairs"] as const;
export type SampleLayout = (typeof SAMPLE_LAYOUTS)[number];

const TONE_S = 1;
const TONE_LEVEL = 0.3;
// Beeps stand in for voices: a sample zip never carries a person's speech (KEHOACH 1.4).
const CLIPS = [
  { file: "mot", text: "bật đèn phòng khách", speaker: "spk_a", hz: 440 },
  { file: "hai", text: "tắt quạt", speaker: "spk_b", hz: 660 },
];

function bytes(text: string): () => Promise<Buffer> {
  return () => Promise.resolve(Buffer.from(text, "utf8"));
}

function audio(folder: string): ZipMember[] {
  return CLIPS.map((one) => ({ name: `${folder}/${one.file}.wav`, open: () => Promise.resolve(toneWav(one.hz, TONE_S, TONE_LEVEL)) }));
}

/** A small corpus in one form, as the import layout reads it: two clips and their words. */
export function sampleZip(layout: SampleLayout): Readable {
  if (layout === "tsv") {
    const rows = CLIPS.map((one) => `clips/${one.file}.wav\t${one.text}\t${one.speaker}\n`).join("");
    return storedZip([{ name: "metadata.tsv", open: bytes(`file\ttext\tspeaker\n${rows}`) }, ...audio("clips")]);
  }
  if (layout === "hf") {
    const rows = CLIPS.map((one) => `${one.file}.wav,${one.text},${one.speaker}\n`).join("");
    return storedZip([{ name: "train/metadata.csv", open: bytes(`file_name,transcription,speaker_id\n${rows}`) }, ...audio("train")]);
  }
  return storedZip([...audio("data"), ...CLIPS.map((one) => ({ name: `data/${one.file}.txt`, open: bytes(`${one.text}\n`) }))]);
}
