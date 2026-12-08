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
import { PACKAGE_BUCKET, PACKAGE_PREFIX } from "../src/modules/packages/packages.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const UNIX_LINK_ATTR = (0o120777 << 16) >>> 0;
const MADE_BY_UNIX = (3 << 8) | 20;

type Who = "admin" | "engineer" | "user";
interface Member {
  name: string;
  data: Buffer;
  deflate?: boolean;
  link?: boolean;
}

// A zip as PKWARE's APPNOTE lays it out, optionally with zip64 end records; enough to feed the api's reader.
function zipOf(members: Member[], zip64 = false): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const member of members) {
    const name = Buffer.from(member.name, "utf8");
    const packed = member.deflate ? deflateRawSync(member.data) : member.data;
    const crc = crc32(member.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(member.deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(member.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(MADE_BY_UNIX, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(member.deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(member.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(member.link ? UNIX_LINK_ATTR : 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const tail: Buffer[] = [];
  if (zip64) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(members.length), 24);
    record.writeBigUInt64LE(BigInt(members.length), 32);
    record.writeBigUInt64LE(BigInt(directory.length), 40);
    record.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
    locator.writeUInt32LE(1, 16);
    tail.push(record, locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip64 ? 0xffff : members.length, 8);
  end.writeUInt16LE(zip64 ? 0xffff : members.length, 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : directory.length, 12);
  end.writeUInt32LE(zip64 ? 0xffffffff : offset, 16);
  return Buffer.concat([...locals, directory, ...tail, end]);
}

const IMAGE = Buffer.from("not really a jpeg, the api never opens it");
const LABEL = Buffer.from("0 0.5 0.5 0.2 0.2\n");

function packageOf(yaml: string, extra: Member[] = [], drop: string[] = []): Member[] {
  const members: Member[] = [
    { name: "model.pt", data: Buffer.from("weights") },
    { name: "data/data.yaml", data: Buffer.from(yaml), deflate: true },
    { name: "data/images/train/a.jpg", data: IMAGE },
    { name: "data/images/train/b.jpg", data: IMAGE },
    { name: "data/labels/train/a.txt", data: LABEL },
    { name: "data/labels/train/b.txt", data: LABEL },
    { name: "data/images/val/c.jpg", data: IMAGE },
    { name: "data/labels/val/c.txt", data: LABEL },
    ...extra,
  ];
  return members.filter((one) => !drop.includes(one.name));
}

const BLOCK_YAML = "path: .\ntrain: images/train\nval: images/val\nnames:\n- người\n- 'ghế, đôn'\nnc: 2\n";

describe("detect packages uploaded as a zip (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let minio: MinioService;
  const run = randomUUID().slice(0, 8);
  const users = {} as Record<Who, { id: string; token: string }>;
  const made: string[] = [];

  const upload = (who: Who, name: string, body: Buffer) =>
    request(app.getHttpServer())
      .post(`/api/packages?name=${name}`)
      .set("Authorization", `Bearer ${users[who].token}`)
      .set("Content-Type", "application/zip")
      .send(body);
  const leftovers = async (): Promise<number> => {
    const client = (minio as unknown as { client: { listObjectsV2: (b: string, p: string, r: boolean) => AsyncIterable<{ name?: string }> } }).client;
    let count = 0;
    for await (const one of client.listObjectsV2(PACKAGE_BUCKET, `${PACKAGE_PREFIX}/`, true)) {
      count += one.name?.endsWith(".zip") ? 1 : 0;
    }
    return count;
  };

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
      const email = `${who}-t31-${run}@test.local`;
      const user = await db.user.create({ data: { email, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
  });

  after(async () => {
    await db.detectLabel.deleteMany({ where: { name: { contains: run } } });
    const rows = await db.detectPackage.findMany({ where: { name: { in: made } } });
    await minio.remove(PACKAGE_BUCKET, [...rows.map((one) => one.objectKey), ...made.map((name) => `${PACKAGE_PREFIX}/${name}.json`)]);
    await db.detectPackage.deleteMany({ where: { name: { in: made } } });
    const ids = Object.values(users).map((one) => one.id);
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("keeps a package with its class names, image counts and a manifest the worker reads", async () => {
    const name = `goi_${run}`;
    made.push(name);
    const body = zipOf(packageOf(BLOCK_YAML));
    const sent = await upload("engineer", name, body);
    assert.equal(sent.status, 201, sent.text);
    assert.deepEqual(sent.body.classes, ["người", "ghế, đôn"]);
    assert.deepEqual(sent.body.images, { train: 2, val: 1, test: 0 });
    assert.equal(sent.body.sha256, createHash("sha256").update(body).digest("hex"));
    assert.equal(sent.body.sizeBytes, body.length);
    const manifest = JSON.parse((await minio.text(PACKAGE_BUCKET, `${PACKAGE_PREFIX}/${name}.json`)) ?? "{}") as { key: string; sha256: string };
    assert.equal(manifest.sha256, sent.body.sha256);
    assert.equal(await minio.sizeOf(PACKAGE_BUCKET, manifest.key), body.length);
    assert.equal(await db.auditLog.count({ where: { subjectId: sent.body.id, action: AUDIT_ACTIONS.PACKAGE_UPLOAD } }), 1);
    const listed = await request(app.getHttpServer()).get("/api/packages").set("Authorization", `Bearer ${users.admin.token}`);
    assert.equal(listed.body.rows[0].name, name);

    const again = await upload("admin", name, body);
    assert.equal(again.status, 409);
    assert.equal(again.body.message, "PACKAGE_TAKEN");
  });

  it("reads a zip64 archive and data.yaml's other two ways of naming classes", async () => {
    for (const [suffix, yaml, zip64] of [
      ["map", "names:\n  0: person\n  1: \"bicycle\"  # a comment\n", true],
      ["flow", "names: [person, 'bicycle']\n", false],
    ] as const) {
      const name = `goi_${suffix}_${run}`;
      made.push(name);
      const sent = await upload("admin", name, zipOf(packageOf(yaml), zip64));
      assert.equal(sent.status, 201, sent.text);
      assert.deepEqual(sent.body.classes, ["person", "bicycle"], suffix);
    }
  });

  it("refuses what is not a well-made package and keeps none of it", async () => {
    const before = await leftovers();
    const cases: [string, Buffer, string][] = [
      ["not_zip", Buffer.from("PK? no, just text that is long enough to have no end record"), "PACKAGE_NOT_ZIP"],
      ["no_model", zipOf(packageOf(BLOCK_YAML, [], ["model.pt"])), "PACKAGE_LAYOUT"],
      ["no_val", zipOf(packageOf(BLOCK_YAML, [], ["data/images/val/c.jpg"])), "PACKAGE_LAYOUT"],
      ["climbs", zipOf(packageOf(BLOCK_YAML, [{ name: "data/../../evil.txt", data: IMAGE }])), "PACKAGE_UNSAFE"],
      ["link", zipOf(packageOf(BLOCK_YAML, [{ name: "data/images/train/l.jpg", data: Buffer.from("/etc/passwd"), link: true }])), "PACKAGE_UNSAFE"],
      ["bomb", zipOf(packageOf(BLOCK_YAML, [{ name: "data/zeros.bin", data: Buffer.alloc(5 * 1024 * 1024), deflate: true }])), "PACKAGE_UNSAFE"],
      ["names", zipOf(packageOf("names: 7\n")), "PACKAGE_NAMES"],
      ["holes", zipOf(packageOf("names:\n  0: person\n  2: cup\n")), "PACKAGE_NAMES"],
      ["vi_short", zipOf(packageOf("names: [person, cup]\nnames_vi: [người]\n")), "PACKAGE_NAMES_VI"],
      ["vi_bad", zipOf(packageOf("names: [person, cup]\nnames_vi: 3\n")), "PACKAGE_NAMES_VI"],
    ];
    for (const [suffix, body, code] of cases) {
      const sent = await upload("admin", `goi_${suffix}_${run}`, body);
      assert.equal(sent.status, 400, `${suffix}: ${sent.text}`);
      assert.equal(sent.body.message, code, suffix);
    }
    const huge = await upload("admin", `goi_huge_${run}`, Buffer.alloc(5 * 1024 * 1024));
    assert.equal(huge.status, 413);
    assert.equal(huge.body.message, "BODY_TOO_LARGE");
    assert.equal(await leftovers(), before, "a refused upload leaves no zip behind");
    assert.equal(await db.detectPackage.count({ where: { name: { contains: run }, NOT: { name: { in: made } } } }), 0);
  });

  it("fills names_vi into the label table for classes still without one, and lets ADMIN and ENGINEER edit them", async () => {
    const name = `goi_vi_${run}`;
    made.push(name);
    const buffalo = `buffalo_${run}`;
    const plough = `plough_${run}`;
    const yaml = `names:\n  0: person\n  1: ${buffalo}\n  2: ${plough}\nnames_vi:\n  0: con người\n  1: trâu\n  2: ""\n`;
    const sent = await upload("engineer", name, zipOf(packageOf(yaml)));
    assert.equal(sent.status, 201, sent.text);
    const as = (who: Who) => ({
      get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
      put: (path: string) => request(app.getHttpServer()).put(path).set("Authorization", `Bearer ${users[who].token}`),
    });
    const labels = await as("user").get("/api/detect-labels");
    assert.equal(labels.status, 200, "every role reads the labels the pages show");
    const byName = new Map((labels.body.rows as { name: string; label: string; source: string }[]).map((one) => [one.name, one]));
    assert.deepEqual(byName.get("person"), { name: "person", label: "người", source: "BUILTIN" }, "a package never overwrites a label");
    assert.deepEqual(byName.get(buffalo), { name: buffalo, label: "trâu", source: "PACKAGE" });
    assert.equal(byName.get(plough), undefined, "a blank names_vi entry leaves the class unlabelled");

    const path = `/api/packages/${sent.body.id}/labels`;
    assert.equal((await as("user").put(path).send({ labels: [{ name: plough, label: "cày" }] })).status, 403);
    const unknown = await as("engineer").put(path).send({ labels: [{ name: "cup", label: "cốc" }] });
    assert.deepEqual([unknown.status, unknown.body.message], [400, "PACKAGE_CLASS_UNKNOWN"]);
    const edited = await as("engineer").put(path).send({ labels: [{ name: plough, label: " cái cày " }, { name: buffalo, label: "" }] });
    assert.equal(edited.status, 200, edited.text);
    assert.deepEqual(edited.body.rows, [
      { name: "person", label: "người", source: "BUILTIN" },
      { name: buffalo, label: null, source: null },
      { name: plough, label: "cái cày", source: "PERSON" },
    ]);
    assert.deepEqual((await as("admin").get(path)).body, edited.body);
    assert.equal(await db.auditLog.count({ where: { subjectId: sent.body.id, action: AUDIT_ACTIONS.PACKAGE_LABELS } }), 1);
  });

  it("lets ADMIN and ENGINEER upload, never a USER, and checks the name", async () => {
    assert.equal((await upload("user", `goi_user_${run}`, zipOf(packageOf(BLOCK_YAML)))).status, 403);
    assert.equal((await upload("admin", "Goi Hoa", zipOf(packageOf(BLOCK_YAML)))).status, 400);
  });
});
