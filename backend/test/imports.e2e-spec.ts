import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { AUDIT_ACTIONS } from "../src/modules/audit/audit-actions.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { zipIndex } from "../src/common/storage/zip-index.js";
import { CAPTURE_BUCKET } from "../src/modules/captures/capture-intake.service.js";
import { IMPORT_BUCKET } from "../src/modules/imports/imports.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const SCREEN_GOAL = { goal: "import-screen", group: "data", description: "Screen", gpu: false, params: ["IMPORT", "KIND"], import: true };

type Who = "admin" | "engineer" | "user";

// A zip as PKWARE's APPNOTE lays it out, enough for the api's readers; members named in deflated are deflated.
function zipOf(members: Record<string, Buffer>, deflated: string[] = []): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [file, data] of Object.entries(members)) {
    const name = Buffer.from(file, "utf8");
    const method = deflated.includes(file) ? 8 : 0;
    const packed = method === 8 ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(members).length, 8);
  end.writeUInt16LE(Object.keys(members).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// Thrift's compact protocol, enough to write a parquet footer: fields by id delta, zigzag varints, binaries, short lists.
function varint(value: number): number[] {
  const out: number[] = [];
  for (; value >= 0x80; value = Math.floor(value / 128)) {
    out.push((value % 128) | 0x80);
  }
  return [...out, value];
}
const i32 = (value: number) => varint(value >= 0 ? value * 2 : -value * 2 - 1);
const binary = (text: string) => [...varint(Buffer.byteLength(text)), ...Buffer.from(text)];
function struct(fields: [number, number, number[]][]): number[] {
  return [...fields.flatMap(([id, type, value], at) => [((id - (fields[at - 1]?.[0] ?? 0)) << 4) | type, ...value]), 0];
}

// A parquet file whose footer declares these top-level columns, groups with their fields, and rows; no real pages.
function parquetOf(columns: [string, string[]][], rows: number): Buffer {
  const leaf = (name: string) => struct([[1, 5, i32(6)], [4, 8, binary(name)]]);
  const elements = [struct([[4, 8, binary("schema")], [5, 5, i32(columns.length)]])];
  for (const [name, fields] of columns) {
    elements.push(fields.length ? struct([[4, 8, binary(name)], [5, 5, i32(fields.length)]]) : leaf(name), ...fields.map(leaf));
  }
  const footer = Buffer.from(struct([[1, 5, i32(1)], [2, 9, [(elements.length << 4) | 12, ...elements.flat()]], [3, 6, i32(rows)]]));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(footer.length, 0);
  return Buffer.concat([Buffer.from("PAR1row groups"), footer, length, Buffer.from("PAR1")]);
}

describe("corpus imports, uploaded or on the server, screened by a worker (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let minio: MinioService;
  const run = randomUUID().slice(0, 8);
  const worker = `t15-${run}`;
  const users = {} as Record<Who, { id: string; token: string }>;
  const names: string[] = [];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const make = async (way: "UPLOAD" | "SERVER", kind = "NOISE") => {
    const name = `kho_${way.toLowerCase()}_${names.length}_${run}`;
    names.push(name);
    const made = await as("engineer").post("/api/imports").send({ name, kind, source: "https://example.org/kho", license: "CC BY 4.0", way });
    assert.equal(made.status, 201, made.text);
    return made.body as { id: string; name: string; state: string; jobId: string | null };
  };
  const sendZip = (id: string, body: Buffer) =>
    as("engineer").post(`/api/imports/${id}/zip`).set("Content-Type", "application/zip").send(body);
  const zipsUnder = async (name: string): Promise<number> => {
    const client = (minio as unknown as { client: { listObjectsV2: (b: string, p: string, r: boolean) => AsyncIterable<{ name?: string }> } }).client;
    let count = 0;
    for await (const one of client.listObjectsV2(IMPORT_BUCKET, `${name}/`, true)) {
      count += one.name?.endsWith(".zip") ? 1 : 0;
    }
    return count;
  };
  const journalBoard = `sr-t41j-${run}`;
  const quietBoard = `sr-t41q-${run}`;
  let seq = 0;
  // A capture as the intake keeps it; a journal entry's note is a WAV in the captures bucket and its words a transcript.
  const capture = async (deviceId: string, mode: "PHOTO" | "JOURNAL", note?: { bytes: Buffer; text: string | null; source: string }) => {
    seq += 1;
    const noteKey = note ? `t41-${run}/${seq}.wav` : null;
    if (note && noteKey) {
      await minio.store(CAPTURE_BUCKET, noteKey, note.bytes);
    }
    const at = new Date(Date.now() - (100 - seq) * 60_000);
    return db.capture.create({
      data: {
        deviceId, boot: 1n, captureSeq: BigInt(seq), uptimeMs: BigInt(seq * 1000), mode, clock: "BOARD", listedAt: at, takenAt: at, late: false,
        imageBytes: 0, noteBytes: note?.bytes.length ?? 0, noteMs: note ? 2500 : 0, noteDropped: 0, noteKey, receivedAt: at,
        noteText: note?.text ?? null,
        transcript: note?.text ? { text: note.text, source: note.source, segments: [], words: [] } : undefined,
      },
    });
  };
  const live = () => db.worker.create({ data: { name: worker, gpu: false, commit: "abc", goals: [SCREEN_GOAL], beatAt: new Date() } });

  before(async () => {
    void validateEnv();
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    minio = app.get(MinioService);
    const hash = await hashPassword(PASSWORD);
    const roles: [Who, Role][] = [["admin", "ADMIN"], ["engineer", "ENGINEER"], ["user", "USER"]];
    for (const [who, role] of roles) {
      const email = `${who}-t15-${run}@test.local`;
      const user = await db.user.create({ data: { email, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
  });

  after(async () => {
    await minio.removePrefix(CAPTURE_BUCKET, `t41-${run}/`);
    await db.capture.deleteMany({ where: { deviceId: { in: [journalBoard, quietBoard] } } });
    await db.device.deleteMany({ where: { deviceId: { in: [journalBoard, quietBoard] } } });
    const rows = await db.importBatch.findMany({ where: { name: { in: names } } });
    for (const name of names) {
      await minio.removePrefix(IMPORT_BUCKET, `${name}/`);
      await minio.remove(IMPORT_BUCKET, [`${name}.json`]);
    }
    await db.importBatch.deleteMany({ where: { name: { in: names } } });
    await db.job.deleteMany({ where: { id: { in: rows.map((one) => one.jobId).filter((one): one is string => one !== null) } } });
    await db.job.deleteMany({ where: { goal: "import-screen", params: { hasSome: names.map((name) => `IMPORT=${name}`) } } });
    await db.worker.deleteMany({ where: { name: worker } });
    const ids = Object.values(users).map((one) => one.id);
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("keeps a server import unqueued with no worker, then screens it and screens again only after a failure", async () => {
    const made = await make("SERVER");
    assert.equal(made.state, "UNQUEUED");
    const early = await as("engineer").post(`/api/imports/${made.id}/screen`);
    assert.equal(early.status, 409);
    assert.equal(early.body.message, "GOAL_UNAVAILABLE");
    await live();
    const queued = await as("engineer").post(`/api/imports/${made.id}/screen`);
    assert.equal(queued.status, 200, queued.text);
    assert.equal(queued.body.state, "QUEUED");
    const job = await db.job.findUniqueOrThrow({ where: { id: queued.body.jobId } });
    assert.deepEqual(job.params, [`IMPORT=${made.name}`, "KIND=NOISE"]);
    assert.equal((await as("engineer").post(`/api/imports/${made.id}/screen`)).body.message, "IMPORT_SCREENING");
    await db.job.update({ where: { id: job.id }, data: { status: "FAILED" } });
    const again = await as("engineer").post(`/api/imports/${made.id}/screen`);
    assert.notEqual(again.body.jobId, job.id);
    const byHand = await as("engineer").post("/api/jobs").send({ goal: "import-screen", params: [`IMPORT=${made.name}`, "KIND=NOISE"] });
    assert.equal(byHand.status, 409);
    assert.equal(byHand.body.message, "GOAL_NEEDS_IMPORT");
  });

  it("takes an upload's zip once, queues its screening, and reads the table once the job is done", async () => {
    const made = await make("UPLOAD");
    assert.equal(made.state, "UPLOADING");
    const body = zipOf({ "phong/a.wav": Buffer.from("RIFF a"), "phong/b.wav": Buffer.from("RIFF b"), "doc.txt": Buffer.from("note") });
    const sent = await sendZip(made.id, body);
    assert.equal(sent.status, 200, sent.text);
    assert.equal(sent.body.state, "QUEUED");
    assert.equal(sent.body.sha256, createHash("sha256").update(body).digest("hex"));
    const manifest = JSON.parse((await minio.text(IMPORT_BUCKET, `${made.name}.json`)) ?? "{}") as { sha256: string; unpackedBytes: number };
    assert.equal(manifest.sha256, sent.body.sha256);
    assert.equal(manifest.unpackedBytes, 16);
    const twice = await sendZip(made.id, body);
    assert.equal(twice.status, 409);
    assert.equal(twice.body.message, "IMPORT_HAS_ZIP");
    assert.equal(await zipsUnder(made.name), 1);
    // Rows milliseconds apart take the database clock, which a resumed machine may step back: compare them as a set.
    assert.deepEqual(
      (await db.auditLog.findMany({ where: { subjectId: made.id } })).map((one) => one.action).sort(),
      [AUDIT_ACTIONS.IMPORT_CREATE, AUDIT_ACTIONS.IMPORT_UPLOAD].sort(),
    );

    await db.job.update({ where: { id: sent.body.jobId }, data: { status: "DONE" } });
    const table = `item\tseconds\treason\nimport/${made.name}/phong/a.wav\t1.2\t\nimport/${made.name}/phong/b.wav\t0.5\tsilent\nimport/${made.name}/phong/c.wav\t\tdecode\n`;
    await minio.put(IMPORT_BUCKET, `${made.name}/report.tsv`, table);
    const read = await as("engineer").get(`/api/imports/${made.id}`);
    assert.equal(read.body.state, "DONE");
    assert.deepEqual([read.body.clips, read.body.kept, read.body.reasons], [3, 1, { silent: 1, decode: 1 }]);
    assert.deepEqual(read.body.firstRejects, [
      { item: `import/${made.name}/phong/b.wav`, seconds: 0.5, reason: "silent" },
      { item: `import/${made.name}/phong/c.wav`, seconds: null, reason: "decode" },
    ]);
    const listed = await as("admin").get(`/api/imports?state=DONE&search=${made.name}`);
    assert.deepEqual(
      (listed.body.rows as { id: string }[]).map((one) => one.id),
      [made.id],
    );
    const counts = await as("admin").get("/api/imports/counts");
    assert.ok(counts.body.byState.DONE >= 1 && counts.body.byKind.NOISE >= 2);
  });

  it("refuses a zip that is not one, climbs out, holds no audio or is too large, and keeps none of it", async () => {
    const made = await make("UPLOAD", "SPEECH");
    const cases: [Buffer, string, number][] = [
      [Buffer.from("not a zip, just bytes long enough to hold no end record at all"), "IMPORT_NOT_ZIP", 400],
      [zipOf({ "../escape.wav": Buffer.from("RIFF") }), "IMPORT_UNSAFE", 400],
      [zipOf({ "readme.txt": Buffer.from("nothing to hear") }), "IMPORT_EMPTY", 400],
      [Buffer.alloc(5 * 1024 * 1024), "BODY_TOO_LARGE", 413],
    ];
    for (const [body, code, status] of cases) {
      const sent = await sendZip(made.id, body);
      assert.equal(sent.status, status, `${code}: ${sent.text}`);
      assert.equal(sent.body.message, code);
    }
    assert.equal(await zipsUnder(made.name), 0);
    assert.equal((await as("engineer").get(`/api/imports/${made.id}`)).body.state, "UPLOADING");
    const server = await make("SERVER");
    assert.equal((await sendZip(server.id, zipOf({ "a.wav": Buffer.from("RIFF") }))).body.message, "IMPORT_NOT_UPLOAD");
    assert.equal((await as("engineer").post(`/api/imports/${made.id}/screen`)).body.message, "IMPORT_NO_ZIP");
  });

  it("reads a zip's metadata.tsv as the import layout will, and refuses one that names what is not there", async () => {
    const made = await make("UPLOAD", "SPEECH");
    const audio = { "clips/a.wav": Buffer.from("RIFF a"), "clips/b.wav": Buffer.from("RIFF b") };
    const listed = (text: string | Buffer) => zipOf({ ...audio, "metadata.tsv": Buffer.isBuffer(text) ? text : Buffer.from(text, "utf8") });
    const cases: [Buffer, string][] = [
      [listed("path\twords\nclips/a.wav\tbật đèn\n"), "IMPORT_LISTING_COLUMNS"],
      [listed("file\ttext\n../a.wav\tbật đèn\n"), "IMPORT_LISTING_UNSAFE"],
      [listed("file\ttext\nclips/c.wav\tbật đèn\n"), "IMPORT_LISTING_MISSING"],
      [listed("file\ttext\nclips/a.wav\t \n"), "IMPORT_LISTING_TEXT"],
      [listed(Buffer.from([0x66, 0x69, 0x6c, 0x65, 0x09, 0x74, 0x65, 0x78, 0x74, 0x0a, 0xff, 0xfe, 0x0a])), "IMPORT_LISTING_ENCODING"],
    ];
    for (const [body, code] of cases) {
      const sent = await sendZip(made.id, body);
      assert.equal(sent.status, 400, `${code}: ${sent.text}`);
      assert.equal(sent.body.message, code);
    }
    assert.equal(await zipsUnder(made.name), 0, "a refused listing leaves no zip");
    // Negative control: the same corpus with a right listing, ./ and CRLF as editors write them, is taken.
    const good = await sendZip(made.id, listed("file\ttext\tspeaker\r\n./clips/a.wav\tbật đèn\tspk_a\r\nclips/b.wav\ttắt quạt\tspk_b\r\n"));
    assert.equal(good.status, 200, good.text);
  });

  it("takes Hugging Face folders and parquet and VLSP pairs as they ship, and refuses each one that will not read", async () => {
    const wav = Buffer.from("RIFF a");
    const audio = { name: "audio", fields: ["bytes", "path"] };
    const said = parquetOf([[audio.name, audio.fields], ["sentence", []], ["speaker_id", []]], 3);
    const cases: [string, Record<string, Buffer>, string | null, string[]?][] = [
      ["SPEECH", { "train/metadata.csv": Buffer.from('file_name,transcription\na.wav,"bật đèn, nhé"\n'), "train/a.wav": wav }, null],
      ["SPEECH", { "test/metadata.jsonl": Buffer.from('{"file_name": "s/a.wav", "sentence": "tắt quạt"}\n\n'), "test/s/a.wav": wav }, null],
      ["SPEECH", { "data/train-0.parquet": said }, null, ["data/train-0.parquet"]],
      ["NOISE", { "data/noise.parquet": parquetOf([[audio.name, audio.fields]], 2) }, null],
      ["SPEECH", { "wav/a.wav": wav, "wav/a.txt": Buffer.from("\uFEFFxin  chào\n"), "README.txt": Buffer.from("about") }, null],
      ["SPEECH", { "train/metadata.csv": Buffer.from("file_name,transcription\nb.wav,x\n"), "train/a.wav": wav }, "IMPORT_LISTING_MISSING"],
      ["SPEECH", { "train/metadata.csv": Buffer.from("path,transcription\na.wav,x\n"), "train/a.wav": wav }, "IMPORT_LISTING_COLUMNS"],
      ["SPEECH", { "train/metadata.csv": Buffer.from('file_name,transcription\na.wav,"x\n'), "train/a.wav": wav }, "IMPORT_LISTING_FORMAT"],
      ["SPEECH", { "metadata.jsonl": Buffer.from('{"file_name": "a.wav"\n'), "a.wav": wav }, "IMPORT_LISTING_FORMAT"],
      ["SPEECH", { "data/x.parquet": parquetOf([["sentence", []]], 1) }, "IMPORT_PARQUET_AUDIO"],
      ["SPEECH", { "data/x.parquet": parquetOf([[audio.name, audio.fields]], 1) }, "IMPORT_LISTING_COLUMNS"],
      ["SPEECH", { "data/x.parquet": Buffer.from("not a parquet") }, "IMPORT_PARQUET_UNREADABLE"],
      ["SPEECH", { "wav/a.wav": wav, "wav/a.txt": Buffer.from("  \n") }, "IMPORT_LISTING_TEXT"],
      ["SPEECH", { "wav/a.wav": wav, "wav/a.txt": Buffer.from([0xff, 0xfe, 0x41]) }, "IMPORT_LISTING_ENCODING"],
      ["NOISE", { "metadata.tsv": Buffer.from("file\nnoise/a.wav\n"), "noise/a.wav": wav }, null],
    ];
    for (const [kind, members, code, deflated] of cases) {
      const made = await make("UPLOAD", kind);
      const sent = await sendZip(made.id, zipOf(members, deflated));
      const label = `${Object.keys(members).join(" ")} as ${kind}`;
      assert.equal(sent.status, code ? 400 : 200, `${label}: ${sent.text}`);
      if (code) {
        assert.equal(sent.body.message, code, label);
      }
    }
  });

  it("serves a sample zip of each form that the check then takes as it is", async () => {
    for (const layout of ["tsv", "hf", "pairs"]) {
      const got = await as("engineer").get(`/api/imports/samples/${layout}`).responseType("blob");
      assert.equal(got.status, 200, layout);
      assert.match(String(got.headers["content-type"]), /^application\/zip/);
      const made = await make("UPLOAD", "SPEECH");
      const sent = await sendZip(made.id, got.body as Buffer);
      assert.equal(sent.status, 200, `${layout}: ${sent.text}`);
    }
    assert.equal((await as("engineer").get("/api/imports/samples/parquet")).status, 400, "parquet has no sample");
    assert.equal((await as("user").get("/api/imports/samples/tsv")).status, 403);
  });

  it("records a fetch from the Hub or an https zip with its pin, queues its screening, and refuses a source it cannot pin", async () => {
    const base = { kind: "SPEECH", source: "https://huggingface.co/datasets/chu/kho", license: "CC BY 4.0", way: "FETCH" };
    const commit = "3F1C6F0E5B0A4D6C9E8F7A6B5C4D3E2F1A0B9C8D";
    const sha256 = "a".repeat(64);
    const fetched = async (name: string, fields: object) => {
      names.push(name);
      return as("engineer").post("/api/imports").send({ ...base, name, ...fields });
    };
    const hub = await fetched(`kho_hf_${run}`, { fetchFrom: "chu/kho-vi.v2", fetchPin: commit, fetchInclude: "data/train-*" });
    assert.equal(hub.status, 201, hub.text);
    assert.deepEqual([hub.body.way, hub.body.fetchFrom, hub.body.fetchPin, hub.body.fetchInclude], ["FETCH", "chu/kho-vi.v2", commit.toLowerCase(), "data/train-*"]);
    assert.ok(["QUEUED", "UNQUEUED"].includes(hub.body.state), hub.body.state);
    const hubManifest = JSON.parse((await minio.text(IMPORT_BUCKET, `kho_hf_${run}.json`)) ?? "{}");
    assert.deepEqual(hubManifest.fetch, { repo: "chu/kho-vi.v2", revision: commit.toLowerCase(), include: "data/train-*" }, "the worker reads the pin as given");
    assert.equal(hubManifest.maxBytes, 4194304, "the import's own ceiling bounds the fetch");
    const zip = await fetched(`kho_url_${run}`, { fetchFrom: "https://kho.example/vlsp.zip", fetchPin: sha256 });
    assert.equal(zip.status, 201, zip.text);
    assert.deepEqual(JSON.parse((await minio.text(IMPORT_BUCKET, `kho_url_${run}.json`)) ?? "{}").fetch, { url: "https://kho.example/vlsp.zip", sha256 });
    const refused: [object, string[]][] = [
      [{ fetchFrom: "chu/kho" }, ["fetchPin"]],
      [{ fetchFrom: "chu/kho", fetchPin: sha256 }, ["fetchPin"]],
      [{ fetchFrom: "http://kho.example/vlsp.zip", fetchPin: sha256 }, ["fetchFrom"]],
      [{ fetchFrom: "https://kho.example/vlsp.zip", fetchPin: commit }, ["fetchPin"]],
      [{ fetchFrom: "https://kho.example/vlsp.zip", fetchPin: sha256, fetchInclude: "data/*" }, ["fetchInclude"]],
      [{ fetchPin: commit }, ["fetchFrom"]],
      [{ way: "UPLOAD", fetchFrom: "chu/kho" }, ["fetchFrom"]],
    ];
    for (const [k, [fields, keys]] of refused.entries()) {
      const sent = await fetched(`kho_bad_${k}_${run}`, fields);
      assert.deepEqual([sent.status, sent.body.message, sent.body.fields], [400, "VALIDATION_FAILED", keys], JSON.stringify(fields));
    }
    assert.equal(await db.importBatch.count({ where: { name: { startsWith: "kho_bad_" }, AND: { name: { endsWith: run } } } }), 0, "a refused source leaves no import");
  });

  it("refuses a name twice, and anyone but ADMIN and ENGINEER", async () => {
    const made = await make("SERVER");
    const twice = await as("admin").post("/api/imports").send({ name: made.name, kind: "RIR", source: "x", license: "y", way: "SERVER" });
    assert.equal(twice.status, 409);
    assert.equal(twice.body.message, "IMPORT_TAKEN");
    assert.equal((await as("user").get("/api/imports")).status, 403);
    assert.equal((await as("user").post("/api/imports").send({ name: `kho_user_${run}`, kind: "RIR", source: "x", license: "y", way: "SERVER" })).status, 403);
  });

  it("packs a board's journal notes with words into a speech import, the machine's unedited words only when asked", async () => {
    await db.device.create({ data: { deviceId: journalBoard, status: "ACTIVE", board: "C", chip: "esp32s3" } });
    await db.device.create({ data: { deviceId: quietBoard, status: "ACTIVE", board: "C", chip: "esp32s3" } });
    const edited = await capture(journalBoard, "JOURNAL", { bytes: Buffer.from("RIFF edited note"), text: "bật đèn phòng khách", source: "PERSON" });
    const heard = await capture(journalBoard, "JOURNAL", { bytes: Buffer.from("RIFF machine note"), text: "tắt quạt", source: "ASR" });
    await capture(journalBoard, "JOURNAL", { bytes: Buffer.from("RIFF unheard note"), text: null, source: "ASR" });
    const tabbed = await capture(journalBoard, "JOURNAL", { bytes: Buffer.from("RIFF tabbed note"), text: "chụp\tảnh\nnhé", source: "PERSON" });
    await capture(journalBoard, "PHOTO");

    const counted = await as("engineer").get(`/api/imports/notes/count?deviceId=${journalBoard}`);
    assert.equal(counted.status, 200, counted.text);
    assert.deepEqual([counted.body.notes, counted.body.noText, counted.body.asrOnly, counted.body.seconds], [2, 1, 1, 5]);
    assert.equal((await as("engineer").get(`/api/imports/notes/count?deviceId=${journalBoard}&withAsr=true`)).body.notes, 3);

    const name = `ghi_chu_${run}`;
    names.push(name);
    const ask = { deviceId: journalBoard, name, source: "Ghi chú nhật ký của board thử" };
    assert.equal((await as("user").post("/api/imports/notes").send(ask)).status, 403);
    const packed = await as("engineer").post("/api/imports/notes").send(ask);
    assert.equal(packed.status, 201, packed.text);
    assert.equal(packed.body.kind, "SPEECH");
    assert.equal(packed.body.license, "Dữ liệu nội bộ: ghi chú nhật ký", "the api writes the licence itself");
    assert.ok(["QUEUED", "UNQUEUED"].includes(packed.body.state), packed.body.state);
    const manifest = JSON.parse((await minio.text(IMPORT_BUCKET, `${name}.json`)) ?? "{}") as { key: string; sha256: string; sizeBytes: number };
    assert.equal(manifest.sha256, packed.body.sha256);
    const stream = await minio.read(IMPORT_BUCKET, manifest.key);
    assert.ok(stream);
    const bytes: Buffer[] = [];
    for await (const piece of stream) {
      bytes.push(piece as Buffer);
    }
    const zipped = Buffer.concat(bytes);
    assert.equal(createHash("sha256").update(zipped).digest("hex"), manifest.sha256);
    const entries = await zipIndex(minio, IMPORT_BUCKET, manifest.key, zipped.length, 1_048_576);
    assert.deepEqual(entries.map((one) => one.name), ["metadata.tsv", `notes/${edited.id}.wav`, `notes/${tabbed.id}.wav`]);
    const listing =
      "file\ttext\tspeaker\ttext_source\n" +
      `notes/${edited.id}.wav\tbật đèn phòng khách\t${journalBoard}\tPERSON\n` +
      `notes/${tabbed.id}.wav\tchụp ảnh nhé\t${journalBoard}\tPERSON\n`;
    assert.ok(zipped.includes(Buffer.from(listing, "utf8")), "the listing, one line a note, its tab and newline folded to spaces");
    assert.ok(zipped.includes(Buffer.from("RIFF edited note")) && !zipped.includes(Buffer.from("RIFF machine note")), "unedited words stay out");
    assert.ok(!entries.some((one) => one.name.includes(heard.id)));

    const again = await as("engineer").post("/api/imports/notes").send(ask);
    assert.equal(again.status, 409);
    assert.equal(again.body.message, "IMPORT_TAKEN");
    const emptyName = `ghi_chu_rong_${run}`;
    const empty = await as("engineer").post("/api/imports/notes").send({ ...ask, deviceId: quietBoard, name: emptyName });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.message, "IMPORT_EMPTY");
    assert.equal(await db.importBatch.count({ where: { name: emptyName } }), 0, "nothing to pack leaves no import behind");
  });
});
