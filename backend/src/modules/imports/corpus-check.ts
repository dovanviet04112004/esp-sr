import { posix } from "node:path";

/** The forms an imported corpus may take, tried in this order (KEHOACH 10.9). */
export type CorpusLayout = "TSV" | "HF_LISTING" | "PARQUET" | "PAIRS" | "FILES";

export const AUDIO = /\.(wav|flac|mp3)$/i;
export const ROOT_LISTING = "metadata.tsv";
export const HF_LISTINGS = ["metadata.csv", "metadata.jsonl"];
export const TSV_FILE_COLUMN = "file";
export const HF_FILE_COLUMN = "file_name";
export const TEXT_COLUMNS = ["text", "transcription", "sentence", "transcript"];
const PARQUET = /\.parquet$/i;
const PARQUET_MAGIC = "PAR1";
const PARQUET_TAIL_BYTES = 8;
const AUDIO_COLUMN = "audio";
const AUDIO_BYTES_FIELD = "bytes";
const WINDOWS_DRIVE = /^[A-Za-z]:/;

/** A listing or a parquet footer that does not read as its form says. */
export class CorpusFormatError extends Error {
  constructor(readonly line?: number) {
    super(line === undefined ? "unreadable" : `line ${line} unreadable`);
  }
}

export function outside(path: string): boolean {
  return path.startsWith("/") || WINDOWS_DRIVE.test(path) || path.includes("\\") || path.split("/").includes("..");
}

export function isParquet(name: string): boolean {
  return PARQUET.test(name);
}

export function isHfListing(name: string): boolean {
  return HF_LISTINGS.includes(posix.basename(name));
}

/** The .txt beside an audio file that holds its words in the pair form. */
export function pairText(audio: string): string {
  return audio.replace(/\.[^./]+$/, ".txt");
}

/** The form of a corpus from the names of its files: the first form it has. */
export function layoutOf(files: string[]): CorpusLayout {
  const held = new Set(files);
  if (held.has(ROOT_LISTING)) {
    return "TSV";
  }
  if (files.some(isHfListing)) {
    return "HF_LISTING";
  }
  if (files.some(isParquet)) {
    return "PARQUET";
  }
  return files.some((name) => AUDIO.test(name) && held.has(pairText(name))) ? "PAIRS" : "FILES";
}

/** The path a listing's file names inside the corpus: relative to the listing's own folder, a leading ./ dropped. */
export function listedPath(listing: string, named: string): string {
  const folder = posix.dirname(listing);
  const clean = named.replace(/^\.\//, "");
  return folder === "." ? clean : `${folder}/${clean}`;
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
    throw new CorpusFormatError(start);
  }
  if (cell !== "" || cells.length > 0) {
    cells.push(cell);
    records.push({ cells, line: start });
  }
  return records.filter((one) => !(one.cells.length === 1 && one.cells[0] === ""));
}

/** One row of a listing, its cells by column, and the line it starts on. */
export interface ListingRow {
  cells: Record<string, string>;
  line: number;
}

/** The columns and rows of a listing as the import layout reads it: TSV without quoting, CSV as RFC 4180, JSONL an
 *  object a line; text whose byte order mark is already dropped.
 *  @throws CorpusFormatError naming the line that does not read */
export function listingRows(name: string, text: string): { columns: string[]; rows: ListingRow[] } {
  if (name.endsWith(".jsonl")) {
    const rows: ListingRow[] = [];
    text.split(/\r?\n/).forEach((one, at) => {
      if (one.trim() === "") {
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(one);
      } catch {
        throw new CorpusFormatError(at + 1);
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new CorpusFormatError(at + 1);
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
  const rows = body.map((one) => ({ cells: Object.fromEntries(columns.map((column, at) => [column, one.cells[at] ?? ""])), line: one.line }));
  return { columns, rows };
}

export function textColumnOf(columns: string[]): string | undefined {
  return TEXT_COLUMNS.find((one) => columns.includes(one));
}

// Thrift's compact protocol, as Parquet writes its footer (Apache Thrift, compact protocol spec).
const T_STOP = 0;
const T_TRUE = 1;
const T_FALSE = 2;
const T_BYTE = 3;
const T_I16 = 4;
const T_I32 = 5;
const T_I64 = 6;
const T_DOUBLE = 7;
const T_BINARY = 8;
const T_LIST = 9;
const T_SET = 10;
const T_MAP = 11;
const T_STRUCT = 12;
const DEPTH_MAX = 64;
const FILE_SCHEMA = 2;
const FILE_ROWS = 3;
const SCHEMA_NAME = 4;
const SCHEMA_CHILDREN = 5;

class Compact {
  private at = 0;

  constructor(private readonly bytes: Uint8Array) {}

  byte(): number {
    const value = this.bytes[this.at];
    if (value === undefined) {
      throw new CorpusFormatError();
    }
    this.at += 1;
    return value;
  }

  varint(): number {
    let value = 0;
    let scale = 1;
    for (;;) {
      const next = this.byte();
      value += (next & 0x7f) * scale;
      if ((next & 0x80) === 0) {
        return value;
      }
      scale *= 128;
      if (scale > 2 ** 63) {
        throw new CorpusFormatError();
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
      throw new CorpusFormatError();
    }
    const out = this.bytes.subarray(this.at, this.at + length);
    this.at += length;
    return out;
  }

  listHead(): { type: number; size: number } {
    const head = this.byte();
    const size = head >> 4 === 15 ? this.varint() : head >> 4;
    return { type: head & 0x0f, size };
  }

  // Each field of a struct in turn; visit reads the ones it wants and says so, the rest are skipped.
  fields(visit: (id: number, type: number) => boolean, depth = 0): void {
    if (depth > DEPTH_MAX) {
      throw new CorpusFormatError();
    }
    let last = 0;
    for (;;) {
      const head = this.byte();
      const type = head & 0x0f;
      if (type === T_STOP) {
        return;
      }
      const delta = head >> 4;
      const id = delta === 0 ? this.zigzag() : last + delta;
      last = id;
      if (!visit(id, type)) {
        this.skip(type, depth + 1);
      }
    }
  }

  skip(type: number, depth: number): void {
    if (depth > DEPTH_MAX) {
      throw new CorpusFormatError();
    }
    switch (type) {
      case T_TRUE:
      case T_FALSE:
        return;
      case T_BYTE:
        this.byte();
        return;
      case T_I16:
      case T_I32:
      case T_I64:
        this.varint();
        return;
      case T_DOUBLE:
        this.binaryOf(8);
        return;
      case T_BINARY:
        this.binary();
        return;
      case T_LIST:
      case T_SET: {
        const { type: inner, size } = this.listHead();
        for (let k = 0; k < size; k += 1) {
          this.element(inner, depth + 1);
        }
        return;
      }
      case T_MAP: {
        const size = this.varint();
        if (size > 0) {
          const kinds = this.byte();
          for (let k = 0; k < size; k += 1) {
            this.element(kinds >> 4, depth + 1);
            this.element(kinds & 0x0f, depth + 1);
          }
        }
        return;
      }
      case T_STRUCT:
        this.fields(() => false, depth + 1);
        return;
      default:
        throw new CorpusFormatError();
    }
  }

  // A boolean inside a list or a map takes a byte of its own.
  private element(type: number, depth: number): void {
    if (type === T_TRUE || type === T_FALSE) {
      this.byte();
    } else {
      this.skip(type, depth);
    }
  }

  private binaryOf(length: number): void {
    if (this.at + length > this.bytes.length) {
      throw new CorpusFormatError();
    }
    this.at += length;
  }
}

/** A top-level column of a parquet file, and the names of its fields when it is a group. */
export interface ParquetColumn {
  name: string;
  fields: string[];
}

/** The top-level columns and the row count a parquet file's footer declares, from the file's last bytes.
 *  @throws CorpusFormatError when tail does not end in a footer that reads, or holds only part of it */
export function parquetFooter(tail: Uint8Array): { columns: ParquetColumn[]; rows: number } {
  const text = new TextDecoder();
  if (tail.length < PARQUET_TAIL_BYTES || text.decode(tail.subarray(tail.length - 4)) !== PARQUET_MAGIC) {
    throw new CorpusFormatError();
  }
  const footerBytes = new DataView(tail.buffer, tail.byteOffset + tail.length - PARQUET_TAIL_BYTES, 4).getUint32(0, true);
  if (footerBytes + PARQUET_TAIL_BYTES > tail.length) {
    throw new CorpusFormatError();
  }
  const reader = new Compact(tail.subarray(tail.length - PARQUET_TAIL_BYTES - footerBytes, tail.length - PARQUET_TAIL_BYTES));
  const schema: { name: string; children: number }[] = [];
  let rows = 0;
  reader.fields((id, type) => {
    if (id === FILE_SCHEMA && type === T_LIST) {
      const { size } = reader.listHead();
      for (let k = 0; k < size; k += 1) {
        const element = { name: "", children: 0 };
        reader.fields((field, kind) => {
          if (field === SCHEMA_NAME && kind === T_BINARY) {
            element.name = text.decode(reader.binary());
            return true;
          }
          if (field === SCHEMA_CHILDREN && kind === T_I32) {
            element.children = reader.zigzag();
            return true;
          }
          return false;
        });
        schema.push(element);
      }
      return true;
    }
    if (id === FILE_ROWS && type === T_I64) {
      rows = reader.zigzag();
      return true;
    }
    return false;
  });
  const [root, ...rest] = schema;
  if (!root) {
    throw new CorpusFormatError();
  }
  // The schema is the column tree depth first: each group's children follow it.
  let at = 0;
  const walk = (depth: number): ParquetColumn => {
    const element = rest[at];
    if (!element || depth > DEPTH_MAX) {
      throw new CorpusFormatError();
    }
    at += 1;
    const fields: string[] = [];
    for (let k = 0; k < element.children; k += 1) {
      fields.push(walk(depth + 1).name);
    }
    return { name: element.name, fields };
  };
  const columns: ParquetColumn[] = [];
  for (let k = 0; k < root.children; k += 1) {
    columns.push(walk(0));
  }
  return { columns, rows };
}

/** Whether a parquet file holds its audio as Hugging Face writes it: a group named audio with the bytes. */
export function holdsAudio(columns: ParquetColumn[]): boolean {
  return columns.some((one) => one.name === AUDIO_COLUMN && one.fields.includes(AUDIO_BYTES_FIELD));
}
