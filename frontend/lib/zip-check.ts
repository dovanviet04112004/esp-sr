// A corpus zip read in the browser before it is sent: its directory and the part that holds its words, checked as the
// api will check them and as the import layout will read them (KEHOACH 10.9).

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const EOCD_BYTES = 22;
const COMMENT_MAX = 65_535;
const LOCATOR_BYTES = 20;
const ZIP64_EOCD_BYTES = 56;
const CENTRAL_BYTES = 46;
const LOCAL_BYTES = 30;
const ZIP64_EXTRA = 0x0001;
const SATURATED16 = 0xffff;
const SATURATED32 = 0xffff_ffff;
const FLAG_ENCRYPTED = 0x1;
const STORED = 0;
const DEFLATED = 8;
const DIRECTORY_MAX_BYTES = 134_217_728;
// The api's own bounds on what it reads of a listing, a pair's .txt and a parquet's tail.
const LISTING_MAX_BYTES = 67_108_864;
const PAIR_TEXT_MAX_BYTES = 65_536;
const PARQUET_FOOTER_MAX_BYTES = 16_777_216;
const READ_AT_ONCE = 8;
const ROOT_LISTING = "metadata.tsv";
const HF_LISTINGS = ["metadata.csv", "metadata.jsonl"];
const TSV_FILE_COLUMN = "file";
const HF_FILE_COLUMN = "file_name";
const TEXT_COLUMNS = ["text", "transcription", "sentence", "transcript"];
const SPEAKER_COLUMNS = ["speaker", "speaker_id", "client_id"];
const AUDIO = /\.(wav|flac|mp3)$/i;
const PARQUET = /\.parquet$/i;
const WINDOWS_DRIVE = /^[A-Za-z]:/;
const SAMPLE_ROWS = 5;

/** The forms an imported corpus may take, tried in this order. */
export type CorpusLayout = "TSV" | "HF_LISTING" | "PARQUET" | "PAIRS" | "FILES";

interface Entry {
  name: string;
  method: number;
  packedBytes: number;
  sizeBytes: number;
  localOffset: number;
  encrypted: boolean;
}

/** One fault or doubt, with how many rows or files share it and the first of them. */
export interface CheckProblem {
  code:
    | "NOT_ZIP"
    | "UNSAFE"
    | "EMPTY"
    | "ENCODING"
    | "FORMAT"
    | "COLUMNS"
    | "LISTING_UNSAFE"
    | "MISSING"
    | "TEXT"
    | "PARQUET_UNREADABLE"
    | "PARQUET_AUDIO"
    | "NO_LISTING"
    | "NESTED_LISTING"
    | "UNLISTED"
    | "DUPLICATE"
    | "OTHER";
  count?: number;
  example?: string;
  line?: number;
}

export interface CorpusCheck {
  layout: CorpusLayout;
  audio: number;
  clips: number;
  columns: string[];
  sample: { file: string; text: string; speaker: string }[];
  parquets: { name: string; rows: number; columns: string[] }[];
  errors: CheckProblem[];
  warnings: CheckProblem[];
}

class NotZip extends Error {}
class Unreadable extends Error {
  constructor(readonly line?: number) {
    super("unreadable");
  }
}

async function bytesOf(file: Blob, from: number, length: number): Promise<DataView> {
  return new DataView(await file.slice(from, from + length).arrayBuffer());
}

function outside(path: string): boolean {
  return path.startsWith("/") || WINDOWS_DRIVE.test(path) || path.includes("\\") || path.split("/").includes("..");
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function pairText(audio: string): string {
  return audio.replace(/\.[^./]+$/, ".txt");
}

function listedPath(listing: string, named: string): string {
  const folder = listing.includes("/") ? listing.slice(0, listing.lastIndexOf("/")) : "";
  const clean = named.replace(/^\.\//, "");
  return folder ? `${folder}/${clean}` : clean;
}

function layoutOf(names: string[]): CorpusLayout {
  const held = new Set(names);
  if (held.has(ROOT_LISTING)) {
    return "TSV";
  }
  if (names.some((name) => HF_LISTINGS.includes(baseName(name)))) {
    return "HF_LISTING";
  }
  if (names.some((name) => PARQUET.test(name))) {
    return "PARQUET";
  }
  return names.some((name) => AUDIO.test(name) && held.has(pairText(name))) ? "PAIRS" : "FILES";
}

async function directoryOf(file: File): Promise<Entry[]> {
  const tailBytes = Math.min(file.size, EOCD_BYTES + COMMENT_MAX);
  const tailAt = file.size - tailBytes;
  const tail = await bytesOf(file, tailAt, tailBytes);
  let end = -1;
  for (let at = tailBytes - EOCD_BYTES; at >= 0; at--) {
    if (tail.getUint32(at, true) === EOCD) {
      end = at;
      break;
    }
  }
  if (end < 0) {
    throw new NotZip();
  }
  let count = tail.getUint16(end + 10, true);
  let size = tail.getUint32(end + 12, true);
  let offset = tail.getUint32(end + 16, true);
  if (count === SATURATED16 || size === SATURATED32 || offset === SATURATED32) {
    const locatorAt = tailAt + end - LOCATOR_BYTES;
    const locator = await bytesOf(file, locatorAt, LOCATOR_BYTES);
    if (locatorAt < 0 || locator.getUint32(0, true) !== ZIP64_LOCATOR) {
      throw new NotZip();
    }
    const record = await bytesOf(file, Number(locator.getBigUint64(8, true)), ZIP64_EOCD_BYTES);
    if (record.getUint32(0, true) !== ZIP64_EOCD) {
      throw new NotZip();
    }
    count = Number(record.getBigUint64(32, true));
    size = Number(record.getBigUint64(40, true));
    offset = Number(record.getBigUint64(48, true));
  }
  if (size > DIRECTORY_MAX_BYTES || offset + size > file.size) {
    throw new NotZip();
  }
  const held = await bytesOf(file, offset, size);
  const names = new TextDecoder("utf-8");
  const entries: Entry[] = [];
  let at = 0;
  for (let index = 0; index < count; index++) {
    if (at + CENTRAL_BYTES > size || held.getUint32(at, true) !== CENTRAL) {
      throw new NotZip();
    }
    const nameBytes = held.getUint16(at + 28, true);
    const extraBytes = held.getUint16(at + 30, true);
    const commentBytes = held.getUint16(at + 32, true);
    const entry: Entry = {
      name: names.decode(new Uint8Array(held.buffer, held.byteOffset + at + CENTRAL_BYTES, nameBytes)),
      method: held.getUint16(at + 10, true),
      packedBytes: held.getUint32(at + 20, true),
      sizeBytes: held.getUint32(at + 24, true),
      localOffset: held.getUint32(at + 42, true),
      encrypted: (held.getUint16(at + 8, true) & FLAG_ENCRYPTED) !== 0,
    };
    // A saturated field's true value sits in the zip64 extra, in this order, only for the fields saturated.
    let extra = at + CENTRAL_BYTES + nameBytes;
    const extraEnd = extra + extraBytes;
    while (extra + 4 <= extraEnd) {
      const tag = held.getUint16(extra, true);
      const length = held.getUint16(extra + 2, true);
      if (tag === ZIP64_EXTRA) {
        let field = extra + 4;
        for (const key of ["sizeBytes", "packedBytes", "localOffset"] as const) {
          if (entry[key] === SATURATED32 && field + 8 <= extra + 4 + length) {
            entry[key] = Number(held.getBigUint64(field, true));
            field += 8;
          }
        }
      }
      extra += 4 + length;
    }
    entries.push(entry);
    at = extraEnd + commentBytes;
  }
  return entries;
}

async function packedOf(file: File, entry: Entry): Promise<Blob> {
  const local = await bytesOf(file, entry.localOffset, LOCAL_BYTES);
  if (local.getUint32(0, true) !== LOCAL) {
    throw new NotZip();
  }
  const dataAt = entry.localOffset + LOCAL_BYTES + local.getUint16(26, true) + local.getUint16(28, true);
  return file.slice(dataAt, dataAt + entry.packedBytes);
}

async function bytesOfEntry(file: File, entry: Entry): Promise<Uint8Array> {
  const packed = await packedOf(file, entry);
  if (entry.method === STORED) {
    return new Uint8Array(await packed.arrayBuffer());
  }
  if (entry.method === DEFLATED) {
    return new Uint8Array(await new Response(packed.stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
  }
  throw new NotZip();
}

// The last bytes of a member, a deflated one inflated as it streams and its head dropped as it goes.
async function tailOfEntry(file: File, entry: Entry, tailBytes: number): Promise<Uint8Array> {
  const packed = await packedOf(file, entry);
  if (entry.method === STORED) {
    return new Uint8Array(await packed.slice(Math.max(0, packed.size - tailBytes)).arrayBuffer());
  }
  if (entry.method !== DEFLATED) {
    throw new NotZip();
  }
  const held: Uint8Array[] = [];
  let heldBytes = 0;
  const reader = packed.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    held.push(part.value);
    heldBytes += part.value.length;
    while (held.length > 1 && heldBytes - (held[0]?.length ?? 0) >= tailBytes) {
      heldBytes -= held.shift()?.length ?? 0;
    }
  }
  const whole = new Uint8Array(heldBytes);
  let at = 0;
  for (const part of held) {
    whole.set(part, at);
    at += part.length;
  }
  return whole.subarray(Math.max(0, whole.length - tailBytes));
}

async function utf8Of(file: File, entry: Entry): Promise<string> {
  const bytes = await bytesOfEntry(file, entry);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
}

// RFC 4180 as Python's csv reads it: quoted fields, doubled quotes, line breaks inside quotes.
function csvRecords(text: string): { cells: string[]; line: number }[] {
  const records: { cells: string[]; line: number }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char === '"' && text[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        line += char === "\n" ? 1 : 0;
        cell += char;
      }
    } else if (char === '"' && cell === "") {
      quoted = true;
    } else if (char === ",") {
      cells.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") {
        at += 1;
      }
      cells.push(cell);
      records.push({ cells, line: start });
      cells = [];
      cell = "";
      line += 1;
      start = line;
    } else {
      cell += char;
    }
  }
  if (quoted) {
    throw new Unreadable(start);
  }
  if (cell !== "" || cells.length > 0) {
    cells.push(cell);
    records.push({ cells, line: start });
  }
  return records.filter((one) => !(one.cells.length === 1 && one.cells[0] === ""));
}

function listingRows(name: string, text: string): { columns: string[]; rows: { cells: Record<string, string>; line: number }[] } {
  if (name.endsWith(".jsonl")) {
    const rows: { cells: Record<string, string>; line: number }[] = [];
    text.split(/\r?\n/).forEach((one, at) => {
      if (one.trim() === "") {
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(one);
      } catch {
        throw new Unreadable(at + 1);
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Unreadable(at + 1);
      }
      const cells = Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, value === null || value === undefined ? "" : String(value)]));
      rows.push({ cells, line: at + 1 });
    });
    return { columns: Object.keys(rows[0]?.cells ?? {}), rows };
  }
  const records = name.endsWith(".csv")
    ? csvRecords(text)
    : text
        .split(/\r?\n/)
        .map((one, at) => ({ cells: one.split("\t"), line: at + 1 }))
        .filter((one) => one.cells.join("").trim() !== "");
  const [head, ...body] = records;
  const columns = (head?.cells ?? []).map((one) => one.trim());
  return { columns, rows: body.map((one) => ({ cells: Object.fromEntries(columns.map((column, at) => [column, one.cells[at] ?? ""])), line: one.line })) };
}

// Thrift's compact protocol as Parquet writes its footer; only the schema's names and the row count are read.
class Compact {
  private at = 0;

  constructor(private readonly bytes: Uint8Array) {}

  byte(): number {
    const value = this.bytes[this.at];
    if (value === undefined) {
      throw new Unreadable();
    }
    this.at += 1;
    return value;
  }

  varint(): number {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const next = this.byte();
      value += (next & 0x7f) * scale;
      if ((next & 0x80) === 0) {
        return value;
      }
      if (scale > 2 ** 56) {
        throw new Unreadable();
      }
    }
  }

  zigzag(): number {
    const raw = this.varint();
    return raw % 2 === 0 ? raw / 2 : -(raw + 1) / 2;
  }

  binary(): Uint8Array {
    const length = this.varint();
    if (this.at + length > this.bytes.length) {
      throw new Unreadable();
    }
    this.at += length;
    return this.bytes.subarray(this.at - length, this.at);
  }

  listSize(): number {
    const head = this.byte();
    return head >> 4 === 15 ? this.varint() : head >> 4;
  }

  fields(visit: (id: number, type: number) => boolean, depth = 0): void {
    let last = 0;
    for (let head = this.byte(); (head & 0x0f) !== 0; head = this.byte()) {
      const id = head >> 4 === 0 ? this.zigzag() : last + (head >> 4);
      last = id;
      if (!visit(id, head & 0x0f)) {
        this.skip(head & 0x0f, depth + 1);
      }
    }
  }

  skip(type: number, depth: number): void {
    if (depth > 64) {
      throw new Unreadable();
    }
    if (type === 3) {
      this.byte();
    } else if (type === 4 || type === 5 || type === 6) {
      this.varint();
    } else if (type === 7) {
      for (let k = 0; k < 8; k += 1) {
        this.byte();
      }
    } else if (type === 8) {
      this.binary();
    } else if (type === 9 || type === 10) {
      const head = this.byte();
      const size = head >> 4 === 15 ? this.varint() : head >> 4;
      for (let k = 0; k < size; k += 1) {
        this.element(head & 0x0f, depth + 1);
      }
    } else if (type === 11) {
      const size = this.varint();
      const kinds = size > 0 ? this.byte() : 0;
      for (let k = 0; k < size; k += 1) {
        this.element(kinds >> 4, depth + 1);
        this.element(kinds & 0x0f, depth + 1);
      }
    } else if (type === 12) {
      this.fields(() => false, depth + 1);
    } else if (type !== 1 && type !== 2) {
      throw new Unreadable();
    }
  }

  // A boolean inside a list or a map takes a byte of its own.
  private element(type: number, depth: number): void {
    if (type === 1 || type === 2) {
      this.byte();
    } else {
      this.skip(type, depth);
    }
  }
}

function parquetFooter(tail: Uint8Array): { columns: { name: string; fields: string[] }[]; rows: number } {
  const text = new TextDecoder();
  if (tail.length < 8 || text.decode(tail.subarray(tail.length - 4)) !== "PAR1") {
    throw new Unreadable();
  }
  const footerBytes = new DataView(tail.buffer, tail.byteOffset + tail.length - 8, 4).getUint32(0, true);
  if (footerBytes + 8 > tail.length) {
    throw new Unreadable();
  }
  const reader = new Compact(tail.subarray(tail.length - 8 - footerBytes, tail.length - 8));
  const schema: { name: string; children: number }[] = [];
  let rows = 0;
  reader.fields((id, type) => {
    if (id === 2 && type === 9) {
      for (let size = reader.listSize(), k = 0; k < size; k += 1) {
        const element = { name: "", children: 0 };
        reader.fields((field, kind) => {
          if (field === 4 && kind === 8) {
            element.name = text.decode(reader.binary());
            return true;
          }
          if (field === 5 && kind === 5) {
            element.children = reader.zigzag();
            return true;
          }
          return false;
        });
        schema.push(element);
      }
      return true;
    }
    if (id === 3 && type === 6) {
      rows = reader.zigzag();
      return true;
    }
    return false;
  });
  const [root, ...rest] = schema;
  if (!root) {
    throw new Unreadable();
  }
  let at = 0;
  const walk = (depth: number): { name: string; fields: string[] } => {
    const element = rest[at];
    if (!element || depth > 64) {
      throw new Unreadable();
    }
    at += 1;
    const fields = Array.from({ length: element.children }, () => walk(depth + 1).name);
    return { name: element.name, fields };
  };
  return { columns: Array.from({ length: root.children }, () => walk(0)), rows };
}

function counted(code: CheckProblem["code"], hits: { example: string; line?: number }[]): CheckProblem[] {
  const first = hits[0];
  return first ? [{ code, count: hits.length, example: first.example, line: first.line }] : [];
}

async function listingsChecked(
  file: File,
  listings: Entry[],
  fileColumn: string,
  names: Set<string>,
  speech: boolean,
  check: CorpusCheck,
): Promise<Set<string>> {
  const named = new Set<string>();
  const leaving: { example: string; line: number }[] = [];
  const missing: { example: string; line: number }[] = [];
  const wordless: { example: string; line: number }[] = [];
  const twice: { example: string; line: number }[] = [];
  if (listings.reduce((sum, one) => sum + one.sizeBytes, 0) > LISTING_MAX_BYTES) {
    check.errors.push({ code: "FORMAT", example: listings[0]?.name });
    return named;
  }
  for (const listing of listings) {
    let read: ReturnType<typeof listingRows>;
    try {
      read = listingRows(listing.name, await utf8Of(file, listing));
    } catch (error) {
      const line = error instanceof Unreadable ? error.line : undefined;
      check.errors.push(error instanceof Unreadable ? { code: "FORMAT", example: listing.name, line } : { code: "ENCODING", example: listing.name });
      continue;
    }
    check.columns = read.columns;
    const textColumn = TEXT_COLUMNS.find((one) => read.columns.includes(one));
    const speakerColumn = SPEAKER_COLUMNS.find((one) => read.columns.includes(one));
    if (!read.columns.includes(fileColumn) || (speech && !textColumn)) {
      check.errors.push({ code: "COLUMNS", example: listing.name });
      continue;
    }
    for (const row of read.rows) {
      const raw = row.cells[fileColumn] ?? "";
      const path = listedPath(listing.name, raw);
      const words = (row.cells[textColumn ?? ""] ?? "").trim();
      const where = { example: `${listing.name}: ${raw}`, line: row.line };
      check.clips += 1;
      if (check.sample.length < SAMPLE_ROWS) {
        check.sample.push({ file: path, text: words, speaker: (row.cells[speakerColumn ?? ""] ?? "").trim() });
      }
      if (outside(raw.replace(/^\.\//, ""))) {
        leaving.push(where);
      } else if (!names.has(path)) {
        missing.push(where);
      }
      if (speech && words === "") {
        wordless.push(where);
      }
      if (named.has(path)) {
        twice.push(where);
      }
      named.add(path);
    }
  }
  check.errors.push(...counted("LISTING_UNSAFE", leaving), ...counted("MISSING", missing), ...counted("TEXT", wordless));
  check.warnings.push(...counted("DUPLICATE", twice));
  return named;
}

async function parquetsChecked(file: File, parquets: Entry[], speech: boolean, check: CorpusCheck): Promise<void> {
  const unreadable: { example: string }[] = [];
  const silent: { example: string }[] = [];
  const wordless: { example: string }[] = [];
  for (const entry of parquets) {
    let footer: ReturnType<typeof parquetFooter>;
    try {
      footer = parquetFooter(await tailOfEntry(file, entry, PARQUET_FOOTER_MAX_BYTES));
    } catch {
      unreadable.push({ example: entry.name });
      continue;
    }
    const names = footer.columns.map((one) => one.name);
    check.parquets.push({ name: entry.name, rows: footer.rows, columns: names });
    check.clips += footer.rows;
    if (!footer.columns.some((one) => one.name === "audio" && one.fields.includes("bytes"))) {
      silent.push({ example: entry.name });
    }
    if (speech && !TEXT_COLUMNS.some((one) => names.includes(one))) {
      wordless.push({ example: entry.name });
    }
  }
  check.errors.push(...counted("PARQUET_UNREADABLE", unreadable), ...counted("PARQUET_AUDIO", silent), ...counted("COLUMNS", wordless));
}

async function pairsChecked(file: File, pairs: [Entry, Entry][], speech: boolean, check: CorpusCheck): Promise<void> {
  const unreadable: { example: string }[] = [];
  const wordless: { example: string }[] = [];
  const oversized: { example: string }[] = [];
  for (let at = 0; at < pairs.length; at += READ_AT_ONCE) {
    await Promise.all(
      pairs.slice(at, at + READ_AT_ONCE).map(async ([audio, text]) => {
        if (text.sizeBytes > PAIR_TEXT_MAX_BYTES) {
          oversized.push({ example: text.name });
          return;
        }
        let words: string;
        try {
          words = (await utf8Of(file, text)).split(/\s+/).filter(Boolean).join(" ");
        } catch {
          unreadable.push({ example: text.name });
          return;
        }
        if (speech && words === "") {
          wordless.push({ example: text.name });
        }
        if (check.sample.length < SAMPLE_ROWS) {
          check.sample.push({ file: audio.name, text: words, speaker: "" });
        }
      }),
    );
  }
  check.clips = pairs.length;
  check.errors.push(...counted("FORMAT", oversized), ...counted("ENCODING", unreadable), ...counted("TEXT", wordless));
}

/** Read a corpus zip's directory and the part holding its words without sending it, and say what the api would refuse
 *  and what only looks wrong. A speech corpus without words only warns: it still screens, it just cannot teach words.
 */
export async function checkCorpus(file: File, kind: string): Promise<CorpusCheck> {
  const check: CorpusCheck = { layout: "FILES", audio: 0, clips: 0, columns: [], sample: [], parquets: [], errors: [], warnings: [] };
  let entries: Entry[];
  try {
    entries = await directoryOf(file);
  } catch {
    check.errors.push({ code: "NOT_ZIP" });
    return check;
  }
  const files = entries.filter((entry) => !entry.name.endsWith("/"));
  const names = new Set(files.map((entry) => entry.name));
  const byName = new Map(files.map((entry) => [entry.name, entry]));
  check.errors.push(...counted("UNSAFE", entries.filter((entry) => outside(entry.name) || entry.encrypted).map((entry) => ({ example: entry.name }))));
  const audio = files.filter((entry) => AUDIO.test(entry.name));
  check.audio = audio.length;
  if (audio.length === 0 && !files.some((entry) => PARQUET.test(entry.name))) {
    check.errors.push({ code: "EMPTY" });
  }
  const speech = kind === "SPEECH";
  check.layout = layoutOf([...names]);
  let used = new Set<string>();
  let heard = new Set<string>();
  try {
    if (check.layout === "TSV" || check.layout === "HF_LISTING") {
      const listings = files.filter((entry) => (check.layout === "TSV" ? entry.name === ROOT_LISTING : HF_LISTINGS.includes(baseName(entry.name))));
      heard = await listingsChecked(file, listings, check.layout === "TSV" ? TSV_FILE_COLUMN : HF_FILE_COLUMN, names, speech, check);
      used = new Set(listings.map((entry) => entry.name));
    } else if (check.layout === "PARQUET") {
      const parquets = files.filter((entry) => PARQUET.test(entry.name));
      await parquetsChecked(file, parquets, speech, check);
      used = new Set(parquets.map((entry) => entry.name));
    } else if (check.layout === "PAIRS") {
      const pairs = audio.flatMap((entry): [Entry, Entry][] => {
        const text = byName.get(pairText(entry.name));
        return text ? [[entry, text]] : [];
      });
      await pairsChecked(file, pairs, speech, check);
      heard = new Set(pairs.map(([entry]) => entry.name));
      used = new Set(pairs.map(([, text]) => text.name));
    } else {
      heard = new Set(audio.map((entry) => entry.name));
      check.clips = audio.length;
    }
  } catch {
    check.errors.push({ code: "NOT_ZIP" });
    return check;
  }
  const nested = files.find((entry) => entry.name !== ROOT_LISTING && entry.name.endsWith(`/${ROOT_LISTING}`));
  if (check.layout === "FILES" && nested) {
    check.warnings.push({ code: "NESTED_LISTING", example: nested.name });
  } else if (check.layout === "FILES" && speech) {
    check.warnings.push({ code: "NO_LISTING" });
  }
  check.warnings.push(
    ...counted("UNLISTED", audio.filter((entry) => !heard.has(entry.name)).map((entry) => ({ example: entry.name }))),
    ...counted(
      "OTHER",
      files.filter((entry) => !AUDIO.test(entry.name) && !used.has(entry.name) && entry !== nested).map((entry) => ({ example: entry.name })),
    ),
  );
  return check;
}
