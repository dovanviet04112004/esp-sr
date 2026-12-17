import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { Env } from "../config/env.schema.js";
import { transcriptSchema, type TranscriptPayload } from "./generated/transcript.js";

const MS_PER_S = 1000;

/** The align service's answer: each line's written words with their times, in the order the lines went. */
export interface Aligned {
  model: string;
  lines: { words: { startMs: number; endMs: number; word: string }[] }[];
}

/** The asr service's check of a sample against its phrase (KEHOACH 10.8). */
export interface Checked {
  transcript: TranscriptPayload;
  /** What it heard and what the phrase says, both as lang_vi reads them. */
  heard: string;
  said: string;
  cer: number;
  /** The accents of lang_vi that say both texts alike. */
  alike: string[];
}

/** Subtitle cues as one text that search reads: their line breaks and no-break spaces become plain spaces. */
export function plain(cues: string[]): string {
  return cues.join(" ").replace(/\s+/g, " ").trim();
}

/** The transcript with the aligner's words and each line's bounds from its own; a line without a word keeps its bounds. */
export function timed(transcript: TranscriptPayload, aligned: Aligned): TranscriptPayload {
  const segments = transcript.segments.map((line, at) => {
    const words = aligned.lines[at]?.words ?? [];
    return words.length > 0 ? { ...line, startMs: words[0].startMs, endMs: words[words.length - 1].endMs } : line;
  });
  return { ...transcript, segments, words: wordsOf(aligned) };
}

/** Cues as a person wrote them, each from its first aligned word to its last; null when the aligner found no word of one. */
export function cuesOf(texts: string[], aligned: Aligned): Pick<TranscriptPayload, "segments" | "words"> | null {
  const segments: TranscriptPayload["segments"] = [];
  for (const [at, text] of texts.entries()) {
    const words = aligned.lines[at]?.words ?? [];
    if (words.length === 0) {
      return null;
    }
    segments.push({ startMs: words[0].startMs, endMs: words[words.length - 1].endMs, text });
  }
  return { segments, words: wordsOf(aligned) };
}

function wordsOf(aligned: Aligned): TranscriptPayload["words"] {
  return aligned.lines.flatMap((line, segment) => line.words.map((word) => ({ ...word, segment })));
}

/** The speech services of KEHOACH 10.8, asr and align, as the api calls them; either may be unset or down. */
@Injectable()
export class SpeechClient {
  readonly asrUrl: string | undefined;
  private readonly asrTimeoutMs: number;
  private readonly alignUrl: string | undefined;
  private readonly alignTimeoutMs: number;

  constructor(config: ConfigService<Env, true>) {
    this.asrUrl = config.get("ASR_URL", { infer: true });
    this.asrTimeoutMs = config.get("ASR_TIMEOUT_SECONDS", { infer: true }) * MS_PER_S;
    this.alignUrl = config.get("ALIGN_URL", { infer: true });
    this.alignTimeoutMs = config.get("ALIGN_TIMEOUT_SECONDS", { infer: true }) * MS_PER_S;
  }

  get aligns(): boolean {
    return this.alignUrl !== undefined;
  }

  /** The aligner's words for lines said in wav, or null when it finds them not said there; down or failing is 503. */
  async align(wav: Buffer, lines: string[]): Promise<Aligned | null> {
    if (!this.alignUrl) {
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
    const answer = await fetch(`${this.alignUrl}/align`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wav: wav.toString("base64"), texts: lines }),
      signal: AbortSignal.timeout(this.alignTimeoutMs),
    }).catch(() => null);
    if (answer?.status === 422 || answer?.status === 400) {
      return null;
    }
    const body = answer?.ok ? ((await answer.json().catch(() => null)) as Aligned | null) : null;
    if (!body || !Array.isArray(body.lines) || body.lines.length !== lines.length) {
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
    return body;
  }

  /** The asr service's check of a sample against its phrase; a refused file comes back as its code, down or failing
   *  throws, so a queue tries again. */
  async check(wav: Buffer, expected: string): Promise<Checked | { refused: string }> {
    if (!this.asrUrl) {
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
    const answer = await fetch(`${this.asrUrl}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wav: wav.toString("base64"), expected }),
      signal: AbortSignal.timeout(this.asrTimeoutMs),
    });
    const body = (await answer.json().catch(() => null)) as Partial<Checked> & { message?: string };
    if (answer.status >= 400 && answer.status < 500) {
      return { refused: body?.message ?? `ASR_${answer.status}` };
    }
    const transcript = transcriptSchema.safeParse(body?.transcript);
    if (!answer.ok || !transcript.success || typeof body.heard !== "string" || typeof body.said !== "string" || typeof body.cer !== "number") {
      throw new Error(`ASR_CHECK_FAILED ${answer.status}`);
    }
    return { transcript: transcript.data, heard: body.heard, said: body.said, cer: body.cer, alike: body.alike ?? [] };
  }
}
