import { CUE_GAP_MS, CUE_HOLD_MS, CUE_MIN_MS, LINE_CHARS } from "./generated/subtitle";
import type { TranscriptPayload } from "./generated/transcript";

const MS_PER_S = 1000;
const MS_PER_MIN = 60 * MS_PER_S;
const MS_PER_H = 60 * MS_PER_MIN;
// A word stays lit this long past its end, so the line does not go dark between two words.
const kWordHoldMs = 250;

/** A word as a cue shows it: gap is what stands before it, a no-break space inside a name; word is its place in words. */
export interface Token {
  text: string;
  gap: string;
  word: number;
}

/** A cue as it is shown: from its first word until hold_ms past its last, never into the next cue (KEHOACH 10.8). */
export interface Cue {
  startMs: number;
  endMs: number;
  /** One line or two; a token's word is -1 when the cue's text and its timed words do not match one to one. */
  lines: Token[][];
}

/** The plain space nearest a text's middle, where it divides best without its sense being known; -1 when it has none. */
function middleOf(text: string): number {
  const middle = text.length / 2;
  let turn = -1;
  for (let at = text.indexOf(" "); at >= 0; at = text.indexOf(" ", at + 1)) {
    if (turn < 0 || Math.abs(at - middle) < Math.abs(turn - middle)) {
      turn = at;
    }
  }
  return turn;
}

/** A cue's text on one line or two: as it was cut, or turned near its middle when it was never laid out. */
export function linesOf(text: string): string[] {
  if (text.includes("\n")) {
    return text.split("\n");
  }
  const turn = text.length > LINE_CHARS ? middleOf(text) : -1;
  return turn < 0 ? [text] : [text.slice(0, turn), text.slice(turn + 1)];
}

/** Text typed or joined by hand laid out as a cue: spaces tidied, on one line when it fits, no-break spaces kept. */
export function laidOut(text: string): string {
  return linesOf(text.replace(/[ \n\t]+/g, " ").trim()).join("\n");
}

/** A cue's text in two, at the word the caret stands in or after; at its line break or middle when the caret is at an end. */
export function halvesOf(text: string, caret: number): [string, string] | null {
  const spaces = [...text.matchAll(/[ \n]+/g)].map((gap) => gap.index);
  const inner = caret > 0 && caret < text.length ? (spaces.filter((at) => at <= caret).at(-1) ?? spaces[0]) : undefined;
  const turn = inner ?? (text.includes("\n") ? text.indexOf("\n") : middleOf(text));
  if (turn === undefined || turn < 0) {
    return null;
  }
  const halves: [string, string] = [laidOut(text.slice(0, turn)), laidOut(text.slice(turn))];
  return halves[0] && halves[1] ? halves : null;
}

/** The cues of a transcript with the times they show at: a gap too short to read as one closes to gap_ms. */
export function cuesOf(transcript: TranscriptPayload): Cue[] {
  const said = transcript.segments.map(() => [] as number[]);
  transcript.words.forEach((word, at) => said[word.segment]?.push(at));
  return transcript.segments.map((segment, at) => {
    const next = transcript.segments[at + 1]?.startMs ?? Infinity;
    const full = Math.max(segment.endMs + CUE_HOLD_MS, segment.startMs + CUE_MIN_MS);
    const endMs = next - full < CUE_HOLD_MS ? Math.max(next - CUE_GAP_MS, segment.startMs + 1) : full;
    const lines = linesOf(segment.text).map((line) => [...line.matchAll(/(\s*)(\S+)/g)].map(([, gap, text]): Token => ({ gap, text, word: -1 })));
    const tokens = lines.flat();
    if (tokens.length === said[at].length) {
      tokens.forEach((token, k) => (token.word = said[at][k]));
    }
    return { startMs: segment.startMs, endMs, lines };
  });
}

/** A cue's words on one line, its no-break spaces kept, as a list shows it. */
export function flatOf(cue: Cue): Token[] {
  return cue.lines.flatMap((line, at) => line.map((token, k) => (at > 0 && k === 0 ? { ...token, gap: " " } : token)));
}

export function textOf(cue: Cue): string {
  return cue.lines.flat().map((token) => token.text).join(" ");
}

/** The cue on screen at a moment, or -1. */
export function cueAt(cues: Cue[], ms: number): number {
  return cues.findIndex((cue) => ms >= cue.startMs && ms < cue.endMs);
}

/** The cue said last by a moment, on screen still or not, or -1 before the first. */
export function cueBy(cues: Cue[], ms: number): number {
  let at = cues.length - 1;
  while (at >= 0 && cues[at].startMs > ms) {
    at -= 1;
  }
  return at;
}

/** The word being said at a moment, or -1: lit from its start until the next one's, at most a little past its own end. */
export function wordAt(words: TranscriptPayload["words"], ms: number): number {
  let low = 0;
  let high = words.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (words[middle].startMs <= ms) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low > 0 && ms < words[low - 1].endMs + kWordHoldMs ? low - 1 : -1;
}

/** A moment as m:ss, h:mm:ss past the hour. */
export function clockOf(ms: number): string {
  const whole = Math.max(0, Math.floor(ms / MS_PER_S));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/** A moment as SubRip writes it, hh:mm:ss,mmm. */
function stamp(ms: number): string {
  const two = (value: number) => String(Math.floor(value)).padStart(2, "0");
  const whole = Math.round(ms);
  const tail = String(whole % MS_PER_S).padStart(3, "0");
  return `${two(whole / MS_PER_H)}:${two((whole % MS_PER_H) / MS_PER_MIN)}:${two((whole % MS_PER_MIN) / MS_PER_S)},${tail}`;
}

/** The cues as a SubRip file, which every player and editor opens. */
export function srtOf(cues: Cue[]): string {
  const written = (cue: Cue) => cue.lines.map((line) => line.map((token) => token.text).join(" ")).join("\n");
  return cues.map((cue, at) => `${at + 1}\n${stamp(cue.startMs)} --> ${stamp(cue.endMs)}\n${written(cue)}\n`).join("\n");
}
