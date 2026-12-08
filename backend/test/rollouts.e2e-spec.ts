import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Release, Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { otaManifestSchema, type OtaManifestPayload } from "../src/common/generated/ota_manifest.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";
import { offerState, RolloutsService } from "../src/modules/releases/rollouts.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const BOARD_API_URL = "http://192.0.2.10:8080/api";
const WAIT_MS = 300_000;
const STUCK_MS = 1_800_000;
// ota_manifest's url holds 256 characters.
const URL_MAX = 256;

type Who = "engineer" | "user";
type Kind = "s3a" | "s3b" | "s31" | "off" | "pending";

describe("OTA rollout: offers, signed image links and each board's state (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  let minio: MinioService;
  const run = randomUUID().slice(0, 8);
  const board = `t19${run}`;
  const boards: Record<Kind, string> = {
    s3a: `sr-t19a-${run}`,
    s3b: `sr-t19b-${run}`,
    s31: `sr-t19s-${run}`,
    off: `sr-t19o-${run}`,
    pending: `sr-t19p-${run}`,
  };
  const users = {} as Record<Who, { id: string; token: string }>;
  const releases = {} as Record<"firmware" | "models" | "s31", Release>;
  const extra: Release[] = [];
  const blob = randomBytes(3000);
  const sent: { deviceId: string; payload: OtaManifestPayload }[] = [];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const offersTo = (deviceId: string) => sent.filter((one) => one.deviceId === deviceId).map((one) => one.payload);
  const status = (deviceId: string, payload: Record<string, unknown>, retained = false) =>
    mqtt.ingest(`sr/${deviceId}/up/status`, Buffer.from(JSON.stringify({ deviceId, state: "ONLINE", ...payload })), retained);
  const stateOf = async (deviceId: string) => (await as("engineer").get(`/api/rollouts/${deviceId}`)).body.offer as { state: string; reason: string | null; busy: boolean };
  // The signed path of the link, under the api's own /api root.
  const pathOf = (url: string) => `/api${url.slice(BOARD_API_URL.length)}`;

  before(async () => {
    process.env.BOARD_API_URL = BOARD_API_URL;
    void validateEnv();
    // ConfigModule reads the environment when app.module loads, so it loads after BOARD_API_URL is set.
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    minio = app.get(MinioService);
    mqtt = app.get(MqttService);
    const send = mqtt.send.bind(mqtt);
    mqtt.send = async (topic, deviceId, payload) => {
      if (topic !== "ota") {
        return send(topic, deviceId, payload);
      }
      sent.push({ deviceId, payload: otaManifestSchema.parse(payload) });
    };
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [["engineer", "ENGINEER"], ["user", "USER"]] as [Who, Role][]) {
      const email = `${who}-t19-${run}@test.local`;
      const phone = role === "USER" ? `08${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${who} ${run}`, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      assert.equal(res.status, 200, res.text);
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    const sha256 = createHash("sha256").update(blob).digest("hex");
    const made = [
      ["firmware", "FIRMWARE", "esp32s3", "0.2.0", null],
      ["models", "MODELS", "esp32s3", `img-${run}`, "0.2.0"],
      ["s31", "FIRMWARE", "esp32s31", "0.2.0", null],
    ] as const;
    for (const [key, kind, chip, version, minFwVersion] of made) {
      const id = randomUUID();
      const objectKey = `releases/${id}.bin`;
      await minio.store(kind === "MODELS" ? "models" : "firmware", objectKey, blob);
      releases[key] = await db.release.create({
        data: { id, kind, chip, board, version, objectKey, sha256, sizeBytes: blob.length, minFwVersion, contents: {}, machine: "t19", commit: "0".repeat(40) },
      });
    }
    const facts = { board, fwVersion: "0.1.0", modelsVersion: "img-00000000" };
    await db.device.createMany({
      data: [
        { deviceId: boards.s3a, status: "ACTIVE", online: true, chip: "esp32s3", ...facts },
        { deviceId: boards.s3b, status: "ACTIVE", online: true, chip: "esp32s3", ...facts },
        { deviceId: boards.s31, status: "ACTIVE", online: true, chip: "esp32s31", ...facts },
        { deviceId: boards.off, status: "ACTIVE", online: false, chip: "esp32s3", ...facts },
        { deviceId: boards.pending, status: "PENDING", online: true, chip: "esp32s3", ...facts },
      ],
    });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.deviceSnapshot.deleteMany({ where: { deviceId: { in: Object.values(boards) } } });
    await db.device.deleteMany({ where: { deviceId: { in: Object.values(boards) } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: Object.values(boards) } }] } });
    for (const release of [...Object.values(releases), ...extra]) {
      await minio.remove(release.kind === "FIRMWARE" ? "firmware" : "models", [release.objectKey]);
    }
    await db.release.deleteMany({ where: { id: { in: [...Object.values(releases), ...extra].map((one) => one.id) } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("offers a firmware only to boards of its chip and board, with a signed link, and says why each other one waits", async () => {
    const wanted = [boards.s3a, boards.s31, boards.off, boards.pending, `sr-t19none-${run}`];
    const res = await as("engineer").post(`/api/releases/${releases.firmware.id}/offer`).send({ deviceIds: wanted });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.offered, [boards.s3a]);
    const codes = Object.fromEntries((res.body.refused as { deviceId: string; code: string }[]).map((one) => [one.deviceId, one.code]));
    assert.deepEqual(codes, {
      [boards.s31]: "RELEASE_WRONG_TARGET",
      [boards.off]: "DEVICE_OFFLINE",
      [boards.pending]: "DEVICE_NOT_ACTIVE",
      [`sr-t19none-${run}`]: "DEVICE_NOT_FOUND",
    });
    assert.equal(offersTo(boards.s31).length, 0, "an S3 image never reaches an S31 board");
    const [manifest] = offersTo(boards.s3a);
    assert.equal(manifest.kind, "FIRMWARE");
    assert.equal(manifest.version, "0.2.0");
    assert.equal(manifest.sizeBytes, blob.length);
    assert.match(manifest.url, new RegExp(`^${BOARD_API_URL}/releases/${releases.firmware.id}/image/${boards.s3a}\\?exp=\\d+&sig=`));
    assert.ok(manifest.url.length <= URL_MAX);
    const audit = await db.auditLog.findFirst({ where: { action: "release.offer", subjectId: boards.s3a } });
    assert.equal(audit?.actorId, users.engineer.id);
    assert.equal((await stateOf(boards.s3a)).state, "WAITING");
  });

  it("refuses a second offer to a board still busy with one, and keeps offers to staff", async () => {
    const again = await as("engineer").post(`/api/releases/${releases.firmware.id}/offer`).send({ deviceIds: [boards.s3a] });
    assert.deepEqual(again.body.refused, [{ deviceId: boards.s3a, code: "OTA_IN_PROGRESS" }]);
    assert.equal(offersTo(boards.s3a).length, 1);
    assert.equal((await as("user").post(`/api/releases/${releases.firmware.id}/offer`).send({ deviceIds: [boards.s3b] })).status, 403);
    assert.equal((await as("user").get("/api/rollouts/fleet")).status, 403);
  });

  it("serves the offered file whole on its signed link, and nothing on a link altered or meant for another board", async () => {
    const url = offersTo(boards.s3a)[0].url;
    const res = await request(app.getHttpServer()).get(pathOf(url)).buffer(true).parse((stream, done) => {
      const parts: Buffer[] = [];
      stream.on("data", (part: Buffer) => parts.push(part));
      stream.on("end", () => done(null, Buffer.concat(parts)));
    });
    assert.equal(res.status, 200);
    assert.equal(Number(res.headers["content-length"]), blob.length);
    assert.ok((res.body as Buffer).equals(blob));
    const forged = `${url.slice(0, -1)}${url.endsWith("A") ? "B" : "A"}`;
    assert.equal((await request(app.getHttpServer()).get(pathOf(forged))).status, 404);
    const otherBoard = url.replace(`/image/${boards.s3a}?`, `/image/${boards.s3b}?`);
    assert.equal((await request(app.getHttpServer()).get(pathOf(otherBoard))).status, 404);
  });

  it("reads the state from the statuses after the offer and never from the broker's kept copy", async () => {
    await status(boards.s3a, { fw: "recovery-0.1.0", lastOtaResult: "NONE" });
    const updating = await stateOf(boards.s3a);
    assert.equal(updating.state, "UPDATING");
    assert.equal(updating.busy, true);
    await status(boards.s3a, { fw: "0.1.0", lastOtaResult: "SHA256_MISMATCH" }, true);
    assert.equal((await stateOf(boards.s3a)).state, "UPDATING", "a retained status is from before the offer");
    await status(boards.s3a, { fw: "0.1.0", lastOtaResult: "FETCH_FAILED" });
    const failed = await stateOf(boards.s3a);
    assert.equal(failed.state, "FAILED");
    assert.equal(failed.reason, "FETCH_FAILED");
    const retry = await as("engineer").post(`/api/releases/${releases.firmware.id}/offer`).send({ deviceIds: [boards.s3a] });
    assert.deepEqual(retry.body.offered, [boards.s3a], "a failed offer may be made again");
    await status(boards.s3a, { fw: "0.2.0", lastOtaResult: "OK" });
    assert.equal((await stateOf(boards.s3a)).state, "DONE");
  });

  it("marks a firmware that never confirmed itself as rolled back", async () => {
    assert.deepEqual((await as("engineer").post(`/api/releases/${releases.firmware.id}/offer`).send({ deviceIds: [boards.s3b] })).body.offered, [boards.s3b]);
    await status(boards.s3b, { fw: "recovery-0.1.0", lastOtaResult: "ROLLED_BACK" });
    assert.equal((await stateOf(boards.s3b)).state, "ROLLED_BACK");
  });

  it("offers models only to a board on firmware at least its floor", async () => {
    const res = await as("engineer").post(`/api/releases/${releases.models.id}/offer`).send({ deviceIds: [boards.s3a, boards.s3b] });
    assert.deepEqual(res.body.offered, [boards.s3a]);
    assert.deepEqual(res.body.refused, [{ deviceId: boards.s3b, code: "RELEASE_NEEDS_FIRMWARE" }]);
    assert.equal(offersTo(boards.s3a).at(-1)?.kind, "MODELS");
  });

  it("offers the same release again with a fresh link to a board waiting in the recovery app past its link", async () => {
    await db.device.update({ where: { deviceId: boards.s3b }, data: { otaLinkExpiresAt: new Date(Date.now() - 1000) } });
    const before = offersTo(boards.s3b).length;
    await status(boards.s3b, { fw: "recovery-0.1.0", lastOtaResult: "REFUSED" });
    const offers = offersTo(boards.s3b);
    assert.equal(offers.length, before + 1);
    assert.equal(offers.at(-1)?.kind, "FIRMWARE");
    const audit = await db.auditLog.findFirst({ where: { action: "release.reoffer", subjectId: boards.s3b } });
    assert.ok(audit, "the re-offer is audited");
    assert.equal(audit.actorId, null);
    assert.equal((await stateOf(boards.s3b)).state, "WAITING");
    const live = await db.device.findUniqueOrThrow({ where: { deviceId: boards.s3b } });
    assert.ok((live.otaLinkExpiresAt?.getTime() ?? 0) > Date.now());
    await status(boards.s3b, { fw: "recovery-0.1.0", lastOtaResult: "NONE" });
    assert.equal(offersTo(boards.s3b).length, before + 1, "a live link is not offered again");
  });

  it("lists a release's boards, filtered and counted, and labels each board row by how it stands", async () => {
    const listed = await as("engineer").get(`/api/devices?search=${run}`);
    assert.equal(listed.status, 200, listed.text);
    const labels = Object.fromEntries((listed.body.rows as { deviceId: string; update: string | null }[]).map((one) => [one.deviceId, one.update]));
    assert.deepEqual(
      [labels[boards.s3a], labels[boards.s3b], labels[boards.off], labels[boards.pending]],
      ["UPDATING", "UPDATING", "BEHIND", null],
      "s3a waits on the models, s3b in the recovery app; a board not taken in has no label",
    );
    const behind = await as("engineer").get(`/api/devices?show=update&search=${run}`);
    assert.deepEqual(
      (behind.body.rows as { deviceId: string }[]).map((one) => one.deviceId).sort(),
      [boards.s3a, boards.s3b, boards.s31, boards.off].sort(),
    );
    assert.ok((await as("engineer").get("/api/devices/counts")).body.update >= 4);
    const offerable = await as("engineer").get(`/api/releases/${releases.firmware.id}/boards?show=offerable`);
    assert.equal(offerable.status, 200, offerable.text);
    assert.deepEqual(offerable.body.rows, [], "s3a runs it, s3b is busy, the rest are offline or not taken in");
    const all = await as("engineer").get(`/api/releases/${releases.firmware.id}/boards`);
    assert.deepEqual(
      (all.body.rows as { deviceId: string }[]).map((one) => one.deviceId),
      [boards.off, boards.s3a, boards.s3b].sort(),
      "only boards taken in, of the release's chip and board",
    );
    const boardCounts = await as("engineer").get(`/api/releases/${releases.firmware.id}/boards/counts`);
    assert.deepEqual(boardCounts.body, { all: 3, offerable: 0, active: 1, done: 1, failed: 0 });
    const card = await as("engineer").get(`/api/rollouts/${boards.off}`);
    assert.equal(card.body.enabled, true);
    assert.deepEqual(
      (card.body.newest as { release: { kind: string }; refusal: string | null }[]).map((one) => [one.release.kind, one.refusal]),
      [
        ["FIRMWARE", "DEVICE_OFFLINE"],
        ["MODELS", "RELEASE_NEEDS_FIRMWARE"],
      ],
    );
  });

  it("sums up each target and brings its boards one step on, one board or all of them", async () => {
    const before = await as("engineer").get("/api/rollouts/fleet");
    assert.equal(before.status, 200, before.text);
    const mine = (before.body as { chip: string; board: string }[]).find((one) => one.chip === "esp32s3" && one.board === board) as Record<string, unknown>;
    assert.deepEqual(
      { firmware: (mine.firmware as { version: string }).version, models: (mine.models as { version: string }).version },
      { firmware: "0.2.0", models: `img-${run}` },
    );
    assert.deepEqual([mine.boards, mine.current, mine.behind, mine.updating, mine.offline], [3, 0, 0, 2, 1]);
    assert.equal((await as("engineer").get(`/api/releases/${releases.firmware.id}`)).body.running, 1, "s3a runs the firmware");
    const busy = await as("engineer").post(`/api/rollouts/${boards.s3a}/update`);
    assert.deepEqual(busy.body.refused, [{ deviceId: boards.s3a, code: "OTA_IN_PROGRESS" }]);
    const stale = { otaOfferedAt: new Date(Date.now() - 2 * WAIT_MS), otaLinkExpiresAt: new Date(Date.now() - 1000), otaReportAt: null };
    await db.device.updateMany({ where: { deviceId: { in: [boards.s3a, boards.s3b] } }, data: stale });
    const one = await as("engineer").post(`/api/rollouts/${boards.s3a}/update`);
    assert.deepEqual(one.body, { offered: [boards.s3a], refused: [] });
    assert.equal(offersTo(boards.s3a).at(-1)?.kind, "MODELS", "s3a runs the newest firmware, so its step is the models");
    const all = await as("engineer").post("/api/rollouts/update").send({ chip: "esp32s3", board });
    assert.equal(all.status, 200, all.text);
    assert.deepEqual(all.body.offered, [boards.s3b]);
    assert.deepEqual(
      Object.fromEntries((all.body.refused as { deviceId: string; code: string }[]).map((r) => [r.deviceId, r.code])),
      { [boards.off]: "DEVICE_OFFLINE", [boards.s3a]: "OTA_IN_PROGRESS" },
    );
    assert.equal(offersTo(boards.s3b).at(-1)?.kind, "FIRMWARE");
    const s31 = await as("engineer").post(`/api/releases/${releases.s31.id}/offer-all`);
    assert.deepEqual(s31.body, { offered: [boards.s31], refused: [] }, "the S31 release reaches the S31 board alone");
    assert.equal((await as("user").post("/api/rollouts/update").send({ chip: "esp32s3", board })).status, 403);
  });

  it("never offers a board running firmware newer than every release a downgrade", async () => {
    const ahead = `sr-t19ah-${run}`;
    await db.device.create({
      data: { deviceId: ahead, status: "ACTIVE", online: true, chip: "esp32s3", board, fwVersion: "0.9.1", modelsVersion: `img-${run}` },
    });
    try {
      const press = await as("engineer").post(`/api/rollouts/${ahead}/update`);
      assert.deepEqual(press.body, { offered: [], refused: [{ deviceId: ahead, code: "RELEASE_ALREADY_RUNNING" }] });
      assert.equal(offersTo(ahead).length, 0);
      const row = (await as("engineer").get(`/api/devices?search=${ahead}`)).body.rows[0] as { update: string | null };
      assert.equal(row.update, null, "0.9.1 is ahead of the newest release, not behind it");
      const listed = (await as("engineer").get(`/api/devices?show=update&search=${ahead}`)).body.rows as unknown[];
      assert.equal(listed.length, 0);
      const card = (await as("engineer").get(`/api/rollouts/${ahead}`)).body as { newest: { release: { kind: string }; refusal: string | null }[] };
      assert.deepEqual(
        card.newest.filter((one) => one.release.kind === "FIRMWARE").map((one) => one.refusal),
        ["RELEASE_ALREADY_RUNNING"],
        "the card offers no firmware older than the board's",
      );
      const older = await db.release.findFirstOrThrow({ where: { kind: "FIRMWARE", chip: "esp32s3", board }, orderBy: { createdAt: "desc" } });
      const back = await as("engineer").post(`/api/releases/${older.id}/offer`).send({ deviceIds: [ahead] });
      assert.deepEqual(back.body, { offered: [ahead], refused: [] }, "a release offered on its own page still takes a board back");
    } finally {
      await db.device.delete({ where: { deviceId: ahead } });
    }
  });

  it("counts and updates only the boards of a project when the device list is filtered by it", async () => {
    const [inside, outside] = [`sr-t19g1-${run}`, `sr-t19g2-${run}`];
    const project = await db.project.create({ data: { key: `rollout_${run}`, name: `Rollout ${run}` } });
    const facts = { status: "ACTIVE" as const, online: true, chip: "esp32s3", board, fwVersion: "0.1.0", modelsVersion: "img-00000000" };
    await db.device.createMany({ data: [{ deviceId: inside, projectId: project.id, ...facts }, { deviceId: outside, ...facts }] });
    try {
      const fleet = await as("engineer").get(`/api/rollouts/fleet?projectId=${project.id}`);
      assert.equal(fleet.status, 200, fleet.text);
      assert.deepEqual(
        (fleet.body as { boards: number; behind: number; behindBoards: { deviceId: string }[] }[]).map((one) => [one.boards, one.behind, one.behindBoards.map((b) => b.deviceId)]),
        [[1, 1, [inside]]],
        "only the target the project has boards of, counting those alone",
      );
      const went = await as("engineer").post("/api/rollouts/update").send({ projectId: project.id });
      assert.deepEqual(went.body, { offered: [inside], refused: [] });
      assert.equal(offersTo(outside).length, 0, "a board outside the project is not asked");
      const gone = await as("engineer").post("/api/rollouts/update").send({ projectId: randomUUID() });
      assert.equal(gone.status, 404);
      assert.equal(gone.body.message, "PROJECT_NOT_FOUND");
    } finally {
      await db.deviceSnapshot.deleteMany({ where: { deviceId: { in: [inside, outside] } } });
      await db.device.deleteMany({ where: { deviceId: { in: [inside, outside] } } });
      await db.project.delete({ where: { id: project.id } });
    }
  });

  it("moves a camera board running the newest firmware and models on to the newest vision image", async () => {
    const cam = `sr-t19c-${run}`;
    const id = randomUUID();
    const objectKey = `releases/${id}.bin`;
    await minio.store("models", objectKey, blob);
    const vision = await db.release.create({
      data: {
        id,
        kind: "VISION",
        chip: "esp32s3",
        board,
        version: `vis-${run}`,
        objectKey,
        sha256: createHash("sha256").update(blob).digest("hex"),
        sizeBytes: blob.length,
        minFwVersion: "0.2.0",
        contents: {},
        machine: "t19",
        commit: "0".repeat(40),
      },
    });
    extra.push(vision);
    await db.device.create({
      data: { deviceId: cam, status: "ACTIVE", online: true, chip: "esp32s3", board, fwVersion: "0.2.0", modelsVersion: `img-${run}` },
    });
    try {
      const fleet = (await as("engineer").get("/api/rollouts/fleet")).body as { board: string; vision: { version: string } | null }[];
      assert.equal(fleet.find((one) => one.board === board)?.vision?.version, `vis-${run}`);
      const moved = await as("engineer").post(`/api/rollouts/${cam}/update`);
      assert.deepEqual(moved.body, { offered: [cam], refused: [] });
      assert.equal(offersTo(cam).at(-1)?.kind, "VISION");
      await status(cam, { fw: "0.2.0", models: `img-${run}`, vision: `vis-${run}`, lastOtaResult: "OK" });
      assert.equal((await stateOf(cam)).state, "DONE", "the board reports the vision image it now runs");
      assert.equal((await as("engineer").get(`/api/releases/${vision.id}`)).body.running, 1);
    } finally {
      await db.deviceSnapshot.deleteMany({ where: { deviceId: cam } });
      await db.device.deleteMany({ where: { deviceId: cam } });
    }
  });

  it("carries one Update press on to the next step once the board reports the one ahead installed", async () => {
    const fresh = `sr-t19f-${run}`;
    await db.device.create({
      data: { deviceId: fresh, status: "ACTIVE", online: true, chip: "esp32s3", board, fwVersion: "0.1.0", modelsVersion: "img-00000000" },
    });
    const kinds = () => offersTo(fresh).map((one) => one.kind);
    try {
      const pressed = await as("engineer").post(`/api/rollouts/${fresh}/update`);
      assert.deepEqual(pressed.body, { offered: [fresh], refused: [] });
      const card = (await as("engineer").get(`/api/rollouts/${fresh}`)).body as { next: { kind: string } | null };
      assert.equal(card.next?.kind, "MODELS", "the card says what the board takes after the firmware");
      await status(fresh, { fw: "recovery-0.1.0", lastOtaResult: "NONE" });
      assert.deepEqual(kinds(), ["FIRMWARE"], "nothing more goes while the board is in the recovery app");
      const installed = { fw: "0.2.0", models: "img-00000000", lastOtaResult: "OK" };
      await Promise.all([status(fresh, installed), status(fresh, installed)]);
      assert.deepEqual(kinds(), ["FIRMWARE", "MODELS"], "the models follow the firmware without a second press, once for two statuses");
      const audit = await db.auditLog.findFirst({ where: { action: "release.offer", subjectId: fresh }, orderBy: { ts: "desc" } });
      assert.equal(audit?.actorId, users.engineer.id, "the follow-up carries the presser's name");
      await status(fresh, { fw: "recovery-0.2.0", lastOtaResult: "NONE" });
      await status(fresh, { fw: "0.2.0", models: `img-${run}`, lastOtaResult: "OK" });
      assert.deepEqual(kinds(), ["FIRMWARE", "MODELS", "VISION"]);
      await status(fresh, { fw: "0.2.0", models: `img-${run}`, vision: `vis-${run}`, lastOtaResult: "OK" });
      assert.equal((await stateOf(fresh)).state, "DONE");
      const done = await db.device.findUniqueOrThrow({ where: { deviceId: fresh } });
      assert.deepEqual([done.otaPressedAt, done.otaNextReleaseId], [null, null], "the press ends with the newest of each kind");
      assert.equal(offersTo(fresh).length, 3);
    } finally {
      await db.deviceSnapshot.deleteMany({ where: { deviceId: fresh } });
      await db.device.deleteMany({ where: { deviceId: fresh } });
    }
  });

  it("ends a press when its step ends short of the release", async () => {
    const stuck = `sr-t19x-${run}`;
    await db.device.create({
      data: { deviceId: stuck, status: "ACTIVE", online: true, chip: "esp32s3", board, fwVersion: "0.1.0", modelsVersion: "img-00000000" },
    });
    try {
      assert.deepEqual((await as("engineer").post(`/api/rollouts/${stuck}/update`)).body.offered, [stuck]);
      await status(stuck, { fw: "0.1.0", lastOtaResult: "FETCH_FAILED" });
      assert.equal((await stateOf(stuck)).state, "FAILED");
      const row = (await as("engineer").get(`/api/devices?search=${stuck}`)).body.rows[0] as { update: string };
      assert.equal(row.update, "FAILED");
      const ended = await db.device.findUniqueOrThrow({ where: { deviceId: stuck } });
      assert.equal(ended.otaPressedAt, null);
      assert.deepEqual(offersTo(stuck).map((one) => one.kind), ["FIRMWARE"], "no models follow a firmware that did not go on");
    } finally {
      await db.deviceSnapshot.deleteMany({ where: { deviceId: stuck } });
      await db.device.deleteMany({ where: { deviceId: stuck } });
    }
  });

  it("follows a fetch as the recovery app reports it: how far, each try's result, a lost link, and a board stuck there", async () => {
    const slow = `sr-t19r-${run}`;
    await db.device.create({
      data: { deviceId: slow, status: "ACTIVE", online: true, chip: "esp32s3", board, fwVersion: "0.1.0", modelsVersion: "img-00000000" },
    });
    const offerOf = async () =>
      (await as("engineer").get(`/api/rollouts/${slow}`)).body.offer as {
        state: string;
        reason: string | null;
        progressPct: number | null;
        offline: boolean;
        recoverySince: string | null;
      };
    try {
      assert.deepEqual((await as("engineer").post(`/api/releases/${releases.firmware.id}/offer`).send({ deviceIds: [slow] })).body.offered, [slow]);
      await status(slow, { fw: "recovery-0.1.0", lastOtaResult: "NONE", otaProgressPct: 40 });
      const fetching = await offerOf();
      assert.deepEqual([fetching.state, fetching.progressPct, fetching.offline], ["UPDATING", 40, false]);
      assert.ok(fetching.recoverySince, "the first report from the recovery app starts its clock");
      await status(slow, { fw: "recovery-0.1.0", lastOtaResult: "FETCH_FAILED" });
      const failedTry = await offerOf();
      assert.deepEqual([failedTry.state, failedTry.reason, failedTry.progressPct], ["UPDATING", "FETCH_FAILED", null]);
      assert.equal(failedTry.recoverySince, fetching.recoverySince, "a later report keeps the start");
      await mqtt.ingest(`sr/${slow}/up/status`, Buffer.from(JSON.stringify({ deviceId: slow, state: "OFFLINE" })), false);
      assert.equal((await offerOf()).offline, true, "the board took the offer and lost its link");
      await db.device.update({ where: { deviceId: slow }, data: { otaRecoverySince: new Date(Date.now() - 31 * 60_000) } });
      assert.equal((await offerOf()).state, "STUCK");
      const row = (await as("engineer").get(`/api/devices?search=${slow}`)).body.rows[0] as { update: string };
      assert.equal(row.update, "FAILED");
      await (app.get(RolloutsService) as unknown as { tellStuck(): Promise<void> }).tellStuck();
      const item = await db.noticeItem.findFirst({ where: { kind: "UPDATE_FAILED", deviceId: slow, state: "OPEN" } });
      assert.equal((item?.facts as { state?: string } | null)?.state, "STUCK", "staff get the work");
      await status(slow, { fw: "0.1.0", lastOtaResult: "FETCH_FAILED" });
      assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId: slow } })).otaRecoverySince, null, "back in its firmware");
    } finally {
      await db.deviceSnapshot.deleteMany({ where: { deviceId: slow } });
      await db.device.deleteMany({ where: { deviceId: slow } });
    }
  });

  it("states an offer as KEHOACH 10.10's table reads it", () => {
    const firmware = { kind: "FIRMWARE" as const, version: "0.2.0" };
    const now = Date.now();
    const base = {
      fwVersion: "0.1.0",
      modelsVersion: "img-00000000",
      visionVersion: null,
      otaOfferedAt: new Date(now - 60_000),
      otaLinkExpiresAt: new Date(now + 60_000),
      otaReportFw: null,
      otaReportResult: null,
      otaReportAt: null,
      otaRecoverySince: null,
    };
    const heard = { otaReportAt: new Date(now - 1000) };
    const recovering = { ...heard, otaReportFw: "recovery-0.1.0", otaReportResult: "FETCH_FAILED" };
    assert.deepEqual(offerState({ ...base, ...recovering, otaRecoverySince: new Date(now - 60_000) }, firmware, now, WAIT_MS, STUCK_MS), {
      state: "UPDATING",
      reason: "FETCH_FAILED",
      busy: true,
    });
    assert.equal(offerState({ ...base, ...recovering, otaRecoverySince: new Date(now - STUCK_MS - 1) }, firmware, now, WAIT_MS, STUCK_MS).state, "STUCK");
    assert.equal(offerState(base, firmware, now, WAIT_MS, STUCK_MS).state, "WAITING");
    assert.equal(offerState(base, firmware, now, WAIT_MS, STUCK_MS).busy, true);
    assert.equal(offerState({ ...base, otaOfferedAt: new Date(now - WAIT_MS - 1) }, firmware, now, WAIT_MS, STUCK_MS).busy, false);
    assert.equal(offerState({ ...base, otaLinkExpiresAt: new Date(now - 1) }, firmware, now, WAIT_MS, STUCK_MS).state, "EXPIRED");
    assert.equal(offerState({ ...base, ...heard, otaReportFw: "0.1.0", otaReportResult: "NONE" }, firmware, now, WAIT_MS, STUCK_MS).state, "INTERRUPTED");
    assert.equal(offerState({ ...base, ...heard, otaReportFw: "0.1.0", otaReportResult: "OK" }, firmware, now, WAIT_MS, STUCK_MS).state, "INTERRUPTED");
    assert.equal(offerState({ ...base, ...heard, otaReportFw: "0.1.0", otaReportResult: "ROLLED_BACK" }, firmware, now, WAIT_MS, STUCK_MS).state, "ROLLED_BACK");
    assert.equal(offerState({ ...base, fwVersion: "0.2.0", ...heard, otaReportResult: "ROLLED_BACK" }, firmware, now, WAIT_MS, STUCK_MS).state, "DONE");
    assert.equal(offerState({ ...base, modelsVersion: "img-1" }, { kind: "MODELS", version: "img-1" }, now, WAIT_MS, STUCK_MS).state, "DONE");
  });

  it("lists a board's releases of one kind, older ones too, and keeps firmware under its images' floor from it", async () => {
    const made = async (kind: Release["kind"], version: string, minFwVersion: string | null, target = board, contents = {}) => {
      const id = randomUUID();
      const objectKey = `releases/${id}.bin`;
      const bytes = randomBytes(64);
      await minio.store(kind === "FIRMWARE" ? "firmware" : "models", objectKey, bytes);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const one = await db.release.create({
        data: { id, kind, chip: "esp32s3", board: target, version, objectKey, sha256, sizeBytes: bytes.length, minFwVersion, contents, machine: "t19", commit: "0".repeat(40) },
      });
      extra.push(one);
      return one;
    };
    const older = await made("FIRMWARE", "0.1.5", null);
    const elsewhere = await made("FIRMWARE", "0.1.6", null, `u19${run}`);
    const classes = ["leaf", "pomelo", "fertiliser"];
    const vision = await made("VISION", `vis-k${run}`, "0.2.5", board, { firmware: null, models: null, vision: { formatVer: 1, name: "agri", inputSize: 512, scorePermille: 250, topK: 32, classes } });
    const [pick, both, free, below, rescue] = ["k", "kb", "kf", "kl", "kr"].map((tag) => `sr-t19${tag}-${run}`);
    const facts = { status: "ACTIVE" as const, online: true, chip: "esp32s3", board };
    await db.device.createMany({
      data: [
        { deviceId: pick, ...facts, fwVersion: "0.2.0", modelsVersion: `img-${run}` },
        { deviceId: both, ...facts, fwVersion: "0.9.0", modelsVersion: `img-${run}`, visionVersion: vision.version },
        { deviceId: free, ...facts, fwVersion: "0.2.0", modelsVersion: "img-00000000" },
        { deviceId: below, ...facts, fwVersion: "0.1.0", modelsVersion: `img-${run}` },
        { deviceId: rescue, ...facts, fwVersion: "recovery-0.1.0", modelsVersion: `img-${run}` },
      ],
    });
    try {
      const listed = await as("engineer").get(`/api/rollouts/${pick}/releases?kind=FIRMWARE`);
      assert.equal(listed.status, 200, listed.text);
      const rows = listed.body.rows as { id: string; createdAt: string; refusal: string | null }[];
      const refusalOf = new Map(rows.map((one) => [one.id, one.refusal]));
      assert.equal(refusalOf.get(releases.firmware.id), "RELEASE_ALREADY_RUNNING", "the firmware the board runs");
      assert.equal(refusalOf.get(older.id), "RELEASE_BELOW_IMAGES", "0.1.5 is under the 0.2.0 its models image needs");
      assert.equal(refusalOf.has(elsewhere.id), false, "another board kind's release is not listed");
      assert.ok(rows.every((one, at) => at === 0 || rows[at - 1].createdAt >= one.createdAt), "newest first");
      const found = (await as("engineer").get(`/api/rollouts/${pick}/releases?kind=FIRMWARE&search=0.1.5`)).body.rows as { id: string }[];
      assert.deepEqual(found.map((one) => one.id), [older.id]);
      const images = (await as("engineer").get(`/api/rollouts/${both}/releases?kind=VISION`)).body.rows as { id: string; classes: string[]; minFwVersion: string; refusal: string }[];
      const shown = images.find((one) => one.id === vision.id);
      assert.deepEqual([shown?.classes, shown?.minFwVersion, shown?.refusal], [classes, "0.2.5", "RELEASE_ALREADY_RUNNING"]);

      const back = await as("engineer").post(`/api/releases/${older.id}/offer`).send({ deviceIds: [pick, free, below, rescue] });
      assert.equal(back.status, 200, back.text);
      assert.deepEqual([...(back.body.offered as string[])].sort(), [free, below, rescue].sort(), "no floor known, already under it, or in the recovery app");
      assert.deepEqual(back.body.refused, [{ deviceId: pick, code: "RELEASE_BELOW_IMAGES" }]);
      const kept = await as("engineer").post(`/api/releases/${releases.firmware.id}/offer`).send({ deviceIds: [both] });
      assert.deepEqual(kept.body.refused, [{ deviceId: both, code: "RELEASE_BELOW_IMAGES" }], "0.2.0 meets the models image but not the 0.2.5 vision image");
      assert.equal(offersTo(pick).length + offersTo(both).length, 0);
      const page = (await as("engineer").get(`/api/releases/${older.id}/boards?search=${pick}`)).body.rows as { deviceId: string; refusal: string }[];
      assert.deepEqual(page.map((one) => [one.deviceId, one.refusal]), [[pick, "RELEASE_BELOW_IMAGES"]], "the release page says why too");
      const camera = (await as("engineer").get(`/api/releases/${vision.id}/boards?search=${both}`)).body.rows as { visionVersion: string; refusal: string }[];
      assert.deepEqual(camera.map((one) => [one.visionVersion, one.refusal]), [[vision.version, "RELEASE_ALREADY_RUNNING"]], "a vision release's list shows the image each board runs");

      const gone = await as("engineer").get(`/api/rollouts/sr-t19none-${run}/releases?kind=FIRMWARE`);
      assert.deepEqual([gone.status, gone.body.message], [404, "DEVICE_NOT_FOUND"]);
      assert.equal((await as("engineer").get(`/api/rollouts/${pick}/releases`)).status, 400, "the kind is required");
      assert.equal((await as("user").get(`/api/rollouts/${pick}/releases?kind=FIRMWARE`)).status, 403);
    } finally {
      await db.deviceSnapshot.deleteMany({ where: { deviceId: { in: [pick, both, free, below, rescue] } } });
      await db.device.deleteMany({ where: { deviceId: { in: [pick, both, free, below, rescue] } } });
    }
  });
});
