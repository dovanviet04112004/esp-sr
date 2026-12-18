import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { crc32 } from "node:zlib";

import { ForbiddenException, UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { ReleaseKind, type Role } from "@prisma/client";
import { Client } from "minio";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { otaManifestSchema } from "../src/common/generated/ota_manifest.js";
import { PublisherGuard } from "../src/common/guards/publisher.guard.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { envSchema, validateEnv, type Env } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MODELS_LAYOUT, VISION_LAYOUT } from "../src/modules/releases/release-image.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const MAX_BYTES = 64 * 1024;
// ESP_CHIP_ID_* of ESP-IDF's esp_app_format.h.
const CHIP_ID = { esp32s3: 0x0009, esp32s31: 0x0020, esp32c3: 0x0005 } as const;
const BUCKETS: Record<ReleaseKind, string> = { FIRMWARE: "firmware", MODELS: "models", VISION: "models" };
const STORAGE_FORMAT = join(process.cwd(), "..", "firmware", "components", "sys_storage", "include", "storage_format.h");
const RUN_PATH = "/repo/ml/artifacts/wake/runs/20261204_t18m";

type Who = "admin" | "engineer" | "user";

interface AppSpec {
  chipId?: number;
  version?: string;
  descMagic?: number;
  signed?: boolean;
}

function sha256(bytes: Buffer | string): Buffer {
  return createHash("sha256").update(bytes).digest();
}

/** A small ESP-IDF app image as the build lays it out: one segment opening with esp_app_desc_t, checksum, sha256. */
function appImage({ chipId = CHIP_ID.esp32s3, version = "0.1.0", descMagic = 0xabcd5432, signed = false }: AppSpec = {}): Buffer {
  const desc = Buffer.alloc(256);
  desc.writeUInt32LE(descMagic, 0);
  desc.write(version, 0x10);
  desc.write("esp_sr", 0x30);
  desc.write("14:10:17", 0x50);
  desc.write("Dec  4 2026", 0x60);
  desc.write("v6.0.2", 0x70);
  const data = Buffer.concat([desc, randomBytes(700)]);
  const header = Buffer.alloc(24);
  header[0] = 0xe9;
  header[1] = 1;
  header.writeUInt16LE(chipId, 12);
  header[23] = 1;
  const segment = Buffer.alloc(8);
  segment.writeUInt32LE(0x3c000020, 0);
  segment.writeUInt32LE(data.length, 4);
  const body = Buffer.concat([header, segment, data]);
  const closed = Buffer.concat([body, Buffer.alloc(((body.length + 16) & ~15) - body.length)]);
  closed[closed.length - 1] = data.reduce((sum, byte) => sum ^ byte, 0xef);
  const image = Buffer.concat([closed, sha256(closed)]);
  if (!signed) {
    return image;
  }
  const sector = Buffer.alloc(4096 - (image.length % 4096));
  return Buffer.concat([image, sector, Buffer.from([0xe7, 0x02, 0x00, 0x00]), Buffer.alloc(1212)]);
}

/** A models image as srpipe.export.pack_models lays it out: the 1 KB header, then each entry 64-byte aligned. */
function modelsImage(entries: { name: string; kind: number; flags?: number }[]): Buffer {
  const header = Buffer.alloc(MODELS_LAYOUT.headerBytes);
  header.writeUInt32LE(MODELS_LAYOUT.magic, 0);
  header.writeUInt32LE(12, 4);
  header.writeUInt32LE(entries.length, 8);
  header.writeUInt32LE(0x5a1c3e7f, 12);
  const parts: Buffer[] = [];
  let at = MODELS_LAYOUT.headerBytes;
  entries.forEach((entry, index) => {
    const data = randomBytes(200 + index * 37);
    const row = 0x40 + index * 64;
    header.write(entry.name, row, "ascii");
    header.writeUInt32LE(at, row + 16);
    header.writeUInt32LE(data.length, row + 20);
    sha256(data).copy(header, row + 24);
    header.writeUInt32LE(entry.kind, row + 56);
    header.writeUInt32LE(entry.flags ?? 0, row + 60);
    const padded = Buffer.concat([data, Buffer.alloc(-data.length & 63)]);
    parts.push(padded);
    at += padded.length;
  });
  return Buffer.concat([header, ...parts]);
}

/** A vision image as srpipe.tasks.detect packs it: the 4 KB SRVI header, then the .espdl at 0x1000. */
function visionImage(classes: string[]): Buffer {
  const espdl = randomBytes(900);
  const header = Buffer.alloc(VISION_LAYOUT.headerBytes);
  header.writeUInt32LE(VISION_LAYOUT.magic, 0);
  header.writeUInt32LE(VISION_LAYOUT.formatVer, 4);
  header.write("yolo-t39", 8, "ascii");
  header.writeUInt16LE(512, 0x28);
  header.writeUInt16LE(classes.length, 0x2a);
  header.writeUInt16LE(250, 0x2c);
  header.writeUInt16LE(32, 0x2e);
  header.writeUInt32LE(VISION_LAYOUT.headerBytes, 0x30);
  header.writeUInt32LE(espdl.length, 0x34);
  sha256(espdl).copy(header, 0x38);
  classes.forEach((name, at) => header.write(name, 0x80 + at * VISION_LAYOUT.classBytes, "utf8"));
  return Buffer.concat([header, espdl]);
}

function modelsVersion(image: Buffer): string {
  return `img-${crc32(image.subarray(0, MODELS_LAYOUT.headerBytes)).toString(16).padStart(8, "0")}`;
}

function flipped(image: Buffer, at: number): Buffer {
  const copy = Buffer.from(image);
  copy[at] ^= 0xff;
  return copy;
}

/** The guard alone, with the machines it is told of, on a request bearing this Authorization header. */
function guarded(publishers: { name: string; digest: string }[], authorization?: string): { opened: boolean; machine?: string } {
  const req: { headers: Record<string, string>; publisher?: string } = { headers: authorization ? { authorization } : {} };
  const config = { get: () => publishers } as unknown as ConfigService<Env, true>;
  const context = { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
  return { opened: new PublisherGuard(config).canActivate(context), machine: req.publisher };
}

describe("releases (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let minio: MinioService;
  let store: Client;
  const run = randomUUID().slice(0, 8);
  const board = `t18${run}`;
  const otherBoard = `t18${run}b`;
  const machines = { here: `t18-here-${run}`, there: `t18-there-${run}` };
  const tokens = { here: randomBytes(32).toString("hex"), there: randomBytes(32).toString("hex") };
  const commit = randomBytes(20).toString("hex");
  const users = {} as Record<Who, { id: string; token: string }>;
  const chains = {} as Record<"mine" | "again" | "elsewhere", string>;

  const as = (who: Who) => ({ get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`) });
  const sendWith = (authorization: string | null, query: Record<string, string>, body: Buffer) => {
    const call = request(app.getHttpServer())
      .post(`/api/releases?${new URLSearchParams(query).toString()}`)
      .set("Content-Type", "application/octet-stream");
    return (authorization === null ? call : call.set("Authorization", authorization)).send(body);
  };
  const send = (query: Record<string, string>, body: Buffer, machine: keyof typeof tokens = "here") =>
    sendWith(`Bearer ${tokens[machine]}`, { commit, ...query }, body);

  async function stored(bucket: string, key: string): Promise<Buffer> {
    const parts: Buffer[] = [];
    for await (const part of await store.getObject(bucket, key)) {
      parts.push(part as Buffer);
    }
    return Buffer.concat(parts);
  }

  before(async () => {
    process.env.RELEASE_MAX_BYTES = String(MAX_BYTES);
    process.env.RELEASE_PUBLISHERS = Object.entries(machines)
      .map(([key, name]) => `${name}:${sha256(tokens[key as keyof typeof tokens]).toString("hex")}`)
      .join(",");
    void validateEnv();
    // ConfigModule reads the environment when app.module loads, so it loads after both are set.
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    minio = app.get(MinioService);
    const config = app.get(ConfigService<Env, true>);
    const at = new URL(config.get("MINIO_URL", { infer: true }) ?? "");
    store = new Client({
      endPoint: at.hostname,
      port: Number(at.port) || undefined,
      useSSL: at.protocol === "https:",
      accessKey: config.get("MINIO_ACCESS_KEY", { infer: true }) ?? "",
      secretKey: config.get("MINIO_SECRET_KEY", { infer: true }) ?? "",
    });
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [["admin", "ADMIN"], ["engineer", "ENGINEER"], ["user", "USER"]] as [Who, Role][]) {
      const email = `${who}-t18-${run}@test.local`;
      const phone = role === "USER" ? `07${String(Date.now()).slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${who} ${run}`, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      assert.equal(res.status, 200, res.text);
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    for (const [key, host] of [["mine", machines.here], ["again", machines.here], ["elsewhere", machines.there]] as const) {
      chains[key] = (await db.chain.create({ data: { chain: "wake", group: "wake", host, run: RUN_PATH, status: "RUNNING" } })).id;
    }
  });

  after(async () => {
    const made = await db.release.findMany({ where: { board: { in: [board, otherBoard] } } });
    for (const kind of Object.values(ReleaseKind)) {
      const keys = made.filter((one) => one.kind === kind).map((one) => one.objectKey);
      if (keys.length > 0) {
        await minio.remove(BUCKETS[kind], keys);
      }
    }
    const ids = Object.values(users).map((one) => one.id);
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: made.map((one) => one.id) } }] } });
    await db.release.deleteMany({ where: { id: { in: made.map((one) => one.id) } } });
    await db.chain.deleteMany({ where: { id: { in: Object.values(chains) } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("keeps a machine's firmware byte for byte, lists it with the machine and commit, and audits it under the machine", async () => {
    const image = appImage({ signed: true });
    const made = await send({ kind: "FIRMWARE", chip: "esp32s3", board, version: "0.1.0", note: "  Bản thử  " }, image);
    assert.equal(made.status, 201, made.text);
    assert.equal(made.body.existing, false);
    const kept = made.body.release;
    assert.deepEqual([kept.machine, kept.commit, kept.chain, kept.run, kept.createdBy, kept.note], [machines.here, commit, null, null, null, "Bản thử"]);
    assert.deepEqual(kept.contents.firmware, { projectName: "esp_sr", idfVersion: "v6.0.2", builtAt: "Dec 4 2026 14:10:17", signed: true });
    const row = await db.release.findUniqueOrThrow({ where: { id: kept.id as string } });
    assert.ok((await stored("firmware", row.objectKey)).equals(image), "MinIO holds the very bytes");
    const audited = await db.auditLog.findFirstOrThrow({ where: { action: "release.publish", subjectId: row.id } });
    assert.equal(audited.actorId, null, "a machine is nobody's account");
    assert.deepEqual([(audited.meta as { machine: string }).machine, (audited.meta as { existing: boolean }).existing], [machines.here, false]);

    for (const term of [machines.here, commit.slice(0, 10), board]) {
      const listed = await as("admin").get(`/api/releases?kind=FIRMWARE&chip=esp32s3&search=${term}`);
      assert.equal(listed.status, 200, listed.text);
      assert.ok(listed.body.rows.some((one: { id: string }) => one.id === row.id), `found by ${term}`);
    }
    assert.equal((await as("engineer").get(`/api/releases?kind=MODELS&search=${board}`)).body.total, 0);
    const counts = (await as("engineer").get("/api/releases/counts")).body as Record<string, number>;
    assert.ok((counts.FIRMWARE ?? 0) >= 1 && (counts.esp32s3 ?? 0) >= 1);
    assert.equal(counts.all, (counts.FIRMWARE ?? 0) + (counts.MODELS ?? 0) + (counts.VISION ?? 0));
    const one = await as("engineer").get(`/api/releases/${row.id}`);
    assert.deepEqual([one.body.machine, one.body.contents.models], [machines.here, null]);
  });

  it("refuses every sender without a machine's token, an ADMIN's session included", async () => {
    const image = appImage({ version: "0.2.0" });
    const query = { kind: "FIRMWARE", chip: "esp32s3", board, version: "0.2.0", commit };
    for (const authorization of [
      null,
      `Bearer ${randomBytes(32).toString("hex")}`,
      `Bearer ${tokens.here.slice(0, 63)}`,
      `Bearer ${users.user.token}`,
      `Bearer ${users.engineer.token}`,
      `Bearer ${users.admin.token}`,
      tokens.here,
    ]) {
      const res = await sendWith(authorization, query, image);
      assert.equal(res.status, 401, res.text);
      assert.equal(res.body.message, "PUBLISH_TOKEN_REJECTED");
    }
    assert.equal(await db.release.count({ where: { board, version: "0.2.0" } }), 0);
    assert.equal((await send({ kind: "FIRMWARE", chip: "esp32s3", board, version: "0.2.0" }, image)).status, 201, "the positive control");
  });

  it("names the machine by its token alone, and stays shut when no machine is set", () => {
    const rows = Object.entries(machines).map(([key, name]) => ({ name, digest: sha256(tokens[key as keyof typeof tokens]).toString("hex") }));
    assert.deepEqual(guarded(rows, `Bearer ${tokens.there}`), { opened: true, machine: machines.there });
    assert.throws(() => guarded(rows, `Bearer ${tokens.there}x`), UnauthorizedException);
    assert.throws(() => guarded([], `Bearer ${tokens.there}`), (fell: unknown) => fell instanceof ForbiddenException && fell.message === "PUBLISHING_OFF");
    const parsed = (held: string) => envSchema.safeParse({ ...process.env, RELEASE_PUBLISHERS: held });
    assert.equal(parsed(`dev-pc:${"a".repeat(64)}, cadpro:${"b".repeat(64)}`).success, true);
    for (const loose of ["dev-pc", `dev-pc:${"a".repeat(63)}`, `dev pc:${"a".repeat(64)}`, `a:${"a".repeat(64)},a:${"b".repeat(64)}`, `a:${"c".repeat(64)},b:${"c".repeat(64)}`]) {
      assert.equal(parsed(loose).success, false, loose);
    }
  });

  it("refuses a firmware built for another chip than the one declared", async () => {
    for (const [image, chip] of [
      [appImage({ chipId: CHIP_ID.esp32s31 }), "esp32s3"],
      [appImage({ chipId: CHIP_ID.esp32s3 }), "esp32s31"],
      [appImage({ chipId: CHIP_ID.esp32c3 }), "esp32s3"],
    ] as const) {
      const res = await send({ kind: "FIRMWARE", chip, board, version: "0.1.0" }, image);
      assert.equal(res.status, 400, res.text);
      assert.equal(res.body.message, "RELEASE_WRONG_CHIP");
    }
    const s31 = await send({ kind: "FIRMWARE", chip: "esp32s31", board }, appImage({ chipId: CHIP_ID.esp32s31, version: "0.1.1" }));
    assert.equal(s31.status, 201, "the same kind of image passes once its own chip is declared");
    assert.equal(s31.body.release.chip, "esp32s31");
  });

  it("refuses a file that is not the image its kind names", async () => {
    const cases: [string, Buffer, string][] = [
      ["FIRMWARE", randomBytes(4096), "RELEASE_NOT_APP_IMAGE"],
      ["FIRMWARE", Buffer.alloc(0), "RELEASE_NOT_APP_IMAGE"],
      ["FIRMWARE", appImage({ descMagic: 0x12345678 }), "RELEASE_NOT_APP_IMAGE"],
      ["FIRMWARE", modelsImage([{ name: "wake", kind: 1 }]), "RELEASE_NOT_APP_IMAGE"],
      ["MODELS", appImage(), "RELEASE_NOT_MODELS_IMAGE"],
      ["MODELS", randomBytes(2048), "RELEASE_NOT_MODELS_IMAGE"],
    ];
    for (const [kind, image, code] of cases) {
      const res = await send({ kind, chip: "esp32s3", board }, image);
      assert.equal(res.status, 400, `${kind} ${code}: ${res.text}`);
      assert.equal(res.body.message, code);
    }
  });

  it("refuses an image cut short or altered after it was built", async () => {
    const firmware = appImage({ version: "0.3.0" });
    const models = modelsImage([{ name: "wake", kind: 1 }, { name: "wake", kind: 2 }]);
    const cases: [string, Buffer][] = [
      ["FIRMWARE", flipped(firmware, 400)],
      ["FIRMWARE", firmware.subarray(0, firmware.length - 40)],
      ["MODELS", flipped(models, MODELS_LAYOUT.headerBytes + 10)],
      ["MODELS", models.subarray(0, models.length - 64)],
    ];
    for (const [kind, image] of cases) {
      const res = await send({ kind, chip: "esp32s3", board }, image);
      assert.equal(res.status, 400, res.text);
      assert.equal(res.body.message, "RELEASE_IMAGE_CORRUPT");
    }
  });

  it("refuses a declared version the file does not carry, a version a board cannot order, and a loose commit", async () => {
    const mismatch = await send({ kind: "FIRMWARE", chip: "esp32s3", board, version: "9.9.9" }, appImage({ version: "0.4.0" }));
    assert.equal(mismatch.body.message, "RELEASE_VERSION_MISMATCH");
    const loose = await send({ kind: "FIRMWARE", chip: "esp32s3", board }, appImage({ version: "v0.4.0-3-gabc-dirty" }));
    assert.equal(loose.body.message, "RELEASE_VERSION_INVALID");
    const shortCommit = await send({ kind: "FIRMWARE", chip: "esp32s3", board, commit: commit.slice(0, 8) }, appImage({ version: "0.4.0" }));
    assert.deepEqual([shortCommit.status, shortCommit.body.fields], [400, ["commit"]]);
    assert.equal(await db.release.count({ where: { board, version: { in: ["9.9.9", "0.4.0"] } } }), 0);
  });

  it("answers the same file for the same target with the release it holds, and a second file under a version taken with a conflict", async () => {
    const image = appImage({ version: "0.5.0" });
    const first = await send({ kind: "FIRMWARE", chip: "esp32s3", board, version: "0.5.0" }, image);
    assert.equal(first.status, 201, first.text);
    const again = await send({ kind: "FIRMWARE", chip: "esp32s3", board, version: "0.5.0", note: "lần hai" }, image, "there");
    assert.equal(again.status, 200, again.text);
    assert.deepEqual([again.body.existing, again.body.release.id, again.body.release.machine, again.body.release.note], [true, first.body.release.id, machines.here, null]);
    assert.equal(await db.auditLog.count({ where: { action: "release.publish", subjectId: first.body.release.id as string } }), 2);
    const elsewhere = await send({ kind: "FIRMWARE", chip: "esp32s3", board: otherBoard, version: "0.5.0" }, image);
    assert.equal(elsewhere.status, 201, "the same file for another board is that board's own release");
    const rebuilt = await send({ kind: "FIRMWARE", chip: "esp32s3", board, version: "0.5.0" }, appImage({ version: "0.5.0" }));
    assert.equal(rebuilt.status, 409, rebuilt.text);
    assert.equal(rebuilt.body.message, "RELEASE_VERSION_TAKEN");
    assert.equal(await db.release.count({ where: { version: "0.5.0", board: { in: [board, otherBoard] } } }), 2);
  });

  it("ties a chain's release to the chain and its run, links a file kept already to the chain that finds it again, and refuses another machine's chain", async () => {
    const image = modelsImage([{ name: "wake", kind: 1 }, { name: "wake", kind: 2 }]);
    const query = { kind: "MODELS", chip: "esp32s3", board, minFwVersion: "0.1.0" };
    const made = await send({ ...query, chainId: chains.mine }, image);
    assert.equal(made.status, 201, made.text);
    assert.deepEqual([made.body.release.chain, made.body.release.run], [{ id: chains.mine, chain: "wake" }, RUN_PATH]);
    const found = await send({ ...query, chainId: chains.again }, image);
    assert.equal(found.status, 200, found.text);
    assert.deepEqual([found.body.existing, found.body.release.id, found.body.release.chain.id], [true, made.body.release.id, chains.mine]);
    const shown = (id: string) => as("engineer").get(`/api/chains/${id}`);
    const expected = { id: made.body.release.id, kind: "MODELS", chip: "esp32s3", board, version: modelsVersion(image) };
    assert.deepEqual((await shown(chains.mine)).body.releases, [{ ...expected, madeHere: true }]);
    assert.deepEqual((await shown(chains.again)).body.releases, [{ ...expected, madeHere: false }]);

    const other = await send({ ...query, chainId: chains.elsewhere }, modelsImage([{ name: "wake", kind: 1 }]));
    assert.equal(other.status, 409, other.text);
    assert.equal(other.body.message, "CHAIN_OTHER_MACHINE");
    assert.deepEqual((await shown(chains.elsewhere)).body.releases, []);
    const ghost = await send({ ...query, chainId: randomUUID() }, modelsImage([{ name: "wake", kind: 1 }]));
    assert.equal(ghost.body.message, "CHAIN_NOT_FOUND");
    const sameMachine = await send({ ...query, chainId: chains.elsewhere }, modelsImage([{ name: "wake", kind: 1 }]), "there");
    assert.equal(sameMachine.status, 201, "the positive control: the machine the chain is pinned to");
  });

  it("names a models image by the crc32 of its header and keeps its entries and its firmware floor", async () => {
    const image = modelsImage([
      { name: "command_ctc", kind: 1, flags: 1 },
      { name: "command_ctc", kind: 2 },
      { name: "speaker_cohort", kind: 4, flags: 1 },
      { name: "pitch", kind: 5 },
      { name: "odd", kind: 9 },
    ]);
    const version = modelsVersion(image);
    const wrong = await send({ kind: "MODELS", chip: "esp32s31", board, version: "img-00000000" }, image);
    assert.equal(wrong.body.message, "RELEASE_VERSION_MISMATCH");
    const floorOnFirmware = await send({ kind: "FIRMWARE", chip: "esp32s3", board, version: "0.6.0", minFwVersion: "0.1.0" }, appImage({ version: "0.6.0" }));
    assert.equal(floorOnFirmware.status, 400);
    assert.deepEqual(floorOnFirmware.body.fields, ["minFwVersion"]);
    const made = await send({ kind: "MODELS", chip: "esp32s31", board, version, minFwVersion: "0.1.0" }, image);
    assert.equal(made.status, 201, made.text);
    assert.equal(made.body.release.version, version);
    assert.equal(made.body.release.minFwVersion, "0.1.0");
    assert.equal(made.body.release.chip, "esp32s31", "a format 12 header names no chip, so the declared one stands");
    assert.equal(made.body.release.contents.models.gridHash, "0x5a1c3e7f");
    assert.deepEqual(
      made.body.release.contents.models.entries.map((one: { name: string; kind: string; inFlash: boolean }) => [one.name, one.kind, one.inFlash]),
      [
        ["command_ctc", "ESPDL", true],
        ["command_ctc", "NORM", false],
        ["speaker_cohort", "COHORT", true],
        ["pitch", "FRONT", false],
        ["odd", "KIND_9", false],
      ],
    );
    const row = await db.release.findUniqueOrThrow({ where: { id: made.body.release.id as string } });
    assert.ok((await stored("models", row.objectKey)).equals(image));
  });

  it("names a vision image by the crc32 of its header, keeps its classes, and refuses one altered or of another kind", async () => {
    const image = visionImage(["người", "xe đạp", "con chó"]);
    const version = `vis-${crc32(image.subarray(0, VISION_LAYOUT.headerBytes)).toString(16).padStart(8, "0")}`;
    const made = await send({ kind: "VISION", chip: "esp32s3", board, minFwVersion: "0.1.0" }, image);
    assert.equal(made.status, 201, made.text);
    assert.equal(made.body.release.version, version);
    assert.equal(made.body.release.minFwVersion, "0.1.0");
    assert.deepEqual(made.body.release.contents.vision, {
      formatVer: 1,
      name: "yolo-t39",
      inputSize: 512,
      scorePermille: 250,
      topK: 32,
      classes: ["người", "xe đạp", "con chó"],
    });
    const row = await db.release.findUniqueOrThrow({ where: { id: made.body.release.id as string } });
    assert.ok((await stored("models", row.objectKey)).equals(image));
    const altered = await send({ kind: "VISION", chip: "esp32s3", board }, flipped(visionImage(["người"]), VISION_LAYOUT.headerBytes + 5));
    assert.equal(altered.body.message, "RELEASE_IMAGE_CORRUPT", "a model off its header's sha256 would leave detect off");
    const models = await send({ kind: "VISION", chip: "esp32s3", board }, modelsImage([{ name: "wake", kind: 1 }]));
    assert.equal(models.body.message, "RELEASE_NOT_VISION_IMAGE");
  });

  it("keeps reading to staff, answers an unknown id as missing, and refuses a file past RELEASE_MAX_BYTES", async () => {
    const someone = (await db.release.findFirstOrThrow({ where: { board } })).id;
    for (const res of [
      await as("user").get("/api/releases"),
      await as("user").get("/api/releases/counts"),
      await as("user").get(`/api/releases/${someone}`),
    ]) {
      assert.equal(res.status, 403, res.text);
      assert.equal(res.body.message, "FORBIDDEN_ROLE");
    }
    const missing = await as("engineer").get(`/api/releases/${randomUUID()}`);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.message, "RELEASE_NOT_FOUND");
    assert.equal((await as("engineer").get("/api/releases/not-a-uuid")).body.message, "ID_INVALID");
    const big = await send({ kind: "FIRMWARE", chip: "esp32s3", board }, Buffer.concat([appImage(), Buffer.alloc(MAX_BYTES)]));
    assert.equal(big.status, 413, big.text);
    assert.equal(big.body.message, "BODY_TOO_LARGE");
  });

  it("reads the models header as storage_format.h lays it out, and the kinds as ota_manifest names them", () => {
    const header = readFileSync(STORAGE_FORMAT, "utf8");
    const defined = (name: string): number => {
      const found = header.match(new RegExp(`^\\s*(?:#define\\s+${name}\\s+|${name}\\s*=\\s*)(0x[0-9a-fA-F]+|\\d+)u?\\b`, "m"));
      assert.ok(found?.[1], `${name} is not in storage_format.h`);
      return Number(found[1]);
    };
    assert.equal(MODELS_LAYOUT.magic, defined("STORAGE_MODEL_MAGIC"));
    assert.equal(MODELS_LAYOUT.headerBytes, defined("STORAGE_MODEL_HEADER_BYTES"));
    assert.equal(MODELS_LAYOUT.maxEntries, defined("STORAGE_MODEL_MAX_ENTRIES"));
    assert.equal(MODELS_LAYOUT.nameBytes, defined("STORAGE_MODEL_NAME_BYTES"));
    assert.equal(MODELS_LAYOUT.inFlash, defined("STORAGE_MODEL_FLAG_IN_FLASH"));
    for (const [name, code] of Object.entries(MODELS_LAYOUT.kinds)) {
      assert.equal(code, defined(`STORAGE_MODEL_KIND_${name}`), name);
    }
    assert.deepEqual(Object.values(ReleaseKind).sort(), [...otaManifestSchema.shape.kind.options].sort());
  });
});
