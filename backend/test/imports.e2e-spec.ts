import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { crc32 } from "node:zlib";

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
import { IMPORT_BUCKET } from "../src/modules/imports/imports.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const SCREEN_GOAL = { goal: "import-screen", group: "data", description: "Screen", gpu: false, params: ["IMPORT", "KIND"], import: true };

type Who = "admin" | "engineer" | "user";

// A stored zip as PKWARE's APPNOTE lays it out, enough for the api's directory reader.
function zipOf(members: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [file, data] of Object.entries(members)) {
    const name = Buffer.from(file, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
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
    assert.deepEqual(
      (await db.auditLog.findMany({ where: { subjectId: made.id }, orderBy: { ts: "asc" } })).map((one) => one.action),
      [AUDIT_ACTIONS.IMPORT_CREATE, AUDIT_ACTIONS.IMPORT_UPLOAD],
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

  it("refuses a name twice, and anyone but ADMIN and ENGINEER", async () => {
    const made = await make("SERVER");
    const twice = await as("admin").post("/api/imports").send({ name: made.name, kind: "RIR", source: "x", license: "y", way: "SERVER" });
    assert.equal(twice.status, 409);
    assert.equal(twice.body.message, "IMPORT_TAKEN");
    assert.equal((await as("user").get("/api/imports")).status, 403);
    assert.equal((await as("user").post("/api/imports").send({ name: `kho_user_${run}`, kind: "RIR", source: "x", license: "y", way: "SERVER" })).status, 403);
  });
});
