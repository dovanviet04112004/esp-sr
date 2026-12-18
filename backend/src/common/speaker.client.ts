import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { Env } from "../config/env.schema.js";

const MS_PER_S = 1000;
const FLOAT_BYTES = 4;
// The extractor's name is asked again this often, so a swapped one is seen without a restart of the api.
const MODEL_FRESH_MS = 60_000;

/** The speaker service's answer: the unit embedding of one recording and the model that made it (KEHOACH 10.18). */
export interface Embedded {
  model: string;
  vector: Float32Array;
}

/** A unit vector as the bytes a Voiceprint or NoteSpeaker keeps: float32, little-endian. */
export function vectorBytes(vector: Float32Array): Uint8Array<ArrayBuffer> {
  const out = new ArrayBuffer(vector.length * FLOAT_BYTES);
  const view = new DataView(out);
  vector.forEach((value, at) => view.setFloat32(at * FLOAT_BYTES, value, true));
  return new Uint8Array(out);
}

export function bytesVector(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Float32Array.from({ length: bytes.byteLength / FLOAT_BYTES }, (_, at) => view.getFloat32(at * FLOAT_BYTES, true));
}

/** The dot product of two vectors of one length; of unit vectors, their cosine. */
export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let at = 0; at < a.length; at++) {
    sum += a[at] * b[at];
  }
  return sum;
}

/** The sum of unit vectors made unit again, as the chip makes a voiceprint (KEHOACH 3.17). */
export function unitSum(vectors: Float32Array[]): Float32Array {
  const sum = new Float32Array(vectors[0].length);
  for (const vector of vectors) {
    vector.forEach((value, at) => (sum[at] += value));
  }
  const norm = Math.sqrt(dot(sum, sum));
  return sum.map((value) => value / norm);
}

/** The speaker service of KEHOACH 10.18 as the api calls it; it may be unset or down. */
@Injectable()
export class SpeakerClient {
  readonly url: string | undefined;
  private readonly timeoutMs: number;
  private held: { model: string; at: number } | null = null;

  constructor(config: ConfigService<Env, true>) {
    this.url = config.get("SPEAKER_URL", { infer: true });
    this.timeoutMs = config.get("SPEAKER_TIMEOUT_SECONDS", { infer: true }) * MS_PER_S;
  }

  /** The unit embedding of one WAV; a refused file comes back as its code, down or failing throws, so a queue tries again. */
  async embed(wav: Buffer): Promise<Embedded | { refused: string }> {
    if (!this.url) {
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
    const answer = await fetch(`${this.url}/embed`, {
      method: "POST",
      headers: { "Content-Type": "audio/wav" },
      body: new Uint8Array(wav),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const body = (await answer.json().catch(() => null)) as { model?: unknown; vector?: unknown; message?: string } | null;
    if (answer.status >= 400 && answer.status < 500) {
      return { refused: body?.message ?? `SPEAKER_${answer.status}` };
    }
    const vector = body?.vector;
    if (!answer.ok || typeof body?.model !== "string" || !Array.isArray(vector) || !vector.every((v) => typeof v === "number")) {
      throw new Error(`SPEAKER_EMBED_FAILED ${answer.status}`);
    }
    this.held = { model: body.model, at: Date.now() };
    return { model: body.model, vector: Float32Array.from(vector as number[]) };
  }

  /** The name of the extractor the service runs now, null while it is unset or down. */
  async model(): Promise<string | null> {
    if (!this.url) {
      return null;
    }
    if (this.held && Date.now() - this.held.at < MODEL_FRESH_MS) {
      return this.held.model;
    }
    const answer = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(this.timeoutMs) }).catch(() => null);
    const body = answer?.ok ? ((await answer.json().catch(() => null)) as { model?: unknown } | null) : null;
    if (typeof body?.model !== "string") {
      return this.held?.model ?? null;
    }
    this.held = { model: body.model, at: Date.now() };
    return body.model;
  }
}
