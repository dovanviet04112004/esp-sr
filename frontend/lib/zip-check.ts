// A corpus zip read in the browser before it is sent: its directory and its root metadata.tsv, checked as the api will
// check them and as the import layout will read them (KEHOACH 10.9).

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
const LISTING_MAX_BYTES = 67_108_864;
const LISTING = "metadata.tsv";
const AUDIO = /\.(wav|flac|mp3)$/i;
const WINDOWS_DRIVE = /^[A-Za-z]:/;
const SAMPLE_ROWS = 5;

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
  code: "NOT_ZIP" | "UNSAFE" | "EMPTY" | "ENCODING" | "COLUMNS" | "LISTING_UNSAFE" | "MISSING" | "TEXT" | "NO_LISTING" | "NESTED_LISTING" | "UNLISTED" | "DUPLICATE" | "OTHER";
  count?: number;
  example?: string;
  line?: number;
}

export interface CorpusCheck {
  audio: number;
  listed: boolean;
  rows: number;
  columns: string[];
  sample: { file: string; text: string; speaker: string }[];
  errors: CheckProblem[];
  warnings: CheckProblem[];
}

class NotZip extends Error {}

async function bytesOf(file: Blob, from: number, length: number): Promise<DataView> {
  return new DataView(await file.slice(from, from + length).arrayBuffer());
}

function outside(path: string): boolean {
  return path.startsWith("/") || WINDOWS_DRIVE.test(path) || path.includes("\\") || path.split("/").includes("..");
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

async function bytesOfEntry(file: File, entry: Entry): Promise<Uint8Array> {
  const local = await bytesOf(file, entry.localOffset, LOCAL_BYTES);
  if (local.getUint32(0, true) !== LOCAL) {
    throw new NotZip();
  }
  const dataAt = entry.localOffset + LOCAL_BYTES + local.getUint16(26, true) + local.getUint16(28, true);
  const packed = file.slice(dataAt, dataAt + entry.packedBytes);
  if (entry.method === STORED) {
    return new Uint8Array(await packed.arrayBuffer());
  }
  if (entry.method === DEFLATED) {
    return new Uint8Array(await new Response(packed.stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
  }
  throw new NotZip();
}

function counted(code: CheckProblem["code"], hits: { example: string; line?: number }[]): CheckProblem[] {
  const first = hits[0];
  return first ? [{ code, count: hits.length, example: first.example, line: first.line }] : [];
}

/** Read a corpus zip's directory and root metadata.tsv without sending it, and say what the api would refuse and what only
 *  looks wrong. A speech corpus without a listing only warns: it still screens, it just cannot teach words.
 */
export async function checkCorpus(file: File, kind: string): Promise<CorpusCheck> {
  const check: CorpusCheck = { audio: 0, listed: false, rows: 0, columns: [], sample: [], errors: [], warnings: [] };
  let entries: Entry[];
  try {
    entries = await directoryOf(file);
  } catch {
    check.errors.push({ code: "NOT_ZIP" });
    return check;
  }
  const files = entries.filter((entry) => !entry.name.endsWith("/"));
  const unsafe = entries.filter((entry) => outside(entry.name) || entry.encrypted);
  check.errors.push(...counted("UNSAFE", unsafe.map((entry) => ({ example: entry.name }))));
  const audio = files.filter((entry) => AUDIO.test(entry.name));
  check.audio = audio.length;
  if (audio.length === 0) {
    check.errors.push({ code: "EMPTY" });
  }
  const listing = files.find((entry) => entry.name === LISTING);
  const nested = files.find((entry) => entry.name !== LISTING && entry.name.endsWith(`/${LISTING}`));
  if (!listing && nested) {
    check.warnings.push({ code: "NESTED_LISTING", example: nested.name });
  }
  const others = files.filter((entry) => !AUDIO.test(entry.name) && entry.name !== LISTING && !entry.name.endsWith(`/${LISTING}`));
  check.warnings.push(...counted("OTHER", others.map((entry) => ({ example: entry.name }))));
  if (!listing) {
    if (kind === "SPEECH" && !nested) {
      check.warnings.push({ code: "NO_LISTING" });
    }
    return check;
  }
  check.listed = true;
  if (listing.sizeBytes > LISTING_MAX_BYTES) {
    check.errors.push({ code: "ENCODING" });
    return check;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(await bytesOfEntry(file, listing));
  } catch {
    check.errors.push({ code: "ENCODING" });
    return check;
  }
  const [head = "", ...lines] = text.replace(/^﻿/, "").split(/\r?\n/);
  check.columns = head.split("\t").map((one) => one.trim());
  const fileAt = check.columns.indexOf("file");
  const textAt = check.columns.indexOf("text");
  const speakerAt = check.columns.indexOf("speaker");
  if (fileAt < 0 || textAt < 0) {
    check.errors.push({ code: "COLUMNS" });
    return check;
  }
  const held = new Set(files.map((entry) => entry.name));
  const named = new Set<string>();
  const leaving: { example: string; line: number }[] = [];
  const missing: { example: string; line: number }[] = [];
  const wordless: { example: string; line: number }[] = [];
  const twice: { example: string; line: number }[] = [];
  lines.forEach((row, index) => {
    if (row.trim() === "") {
      return;
    }
    const line = index + 2;
    const cells = row.split("\t");
    const path = (cells[fileAt] ?? "").replace(/^\.\//, "");
    check.rows += 1;
    if (check.sample.length < SAMPLE_ROWS) {
      check.sample.push({ file: path, text: (cells[textAt] ?? "").trim(), speaker: speakerAt < 0 ? "" : (cells[speakerAt] ?? "").trim() });
    }
    if (outside(path)) {
      leaving.push({ example: path, line });
    } else if (!held.has(path)) {
      missing.push({ example: path, line });
    }
    if ((cells[textAt] ?? "").trim() === "") {
      wordless.push({ example: path, line });
    }
    if (named.has(path)) {
      twice.push({ example: path, line });
    }
    named.add(path);
  });
  check.errors.push(...counted("LISTING_UNSAFE", leaving), ...counted("MISSING", missing), ...counted("TEXT", wordless));
  check.warnings.push(
    ...counted("UNLISTED", audio.filter((entry) => !named.has(entry.name)).map((entry) => ({ example: entry.name }))),
    ...counted("DUPLICATE", twice),
  );
  return check;
}
