import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";

type Who = "engineer" | "owner";

describe("projects: the line a board reports, its counts, and the defaults it gets as it is taken in (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const keys = { journal: `e2e_j${run}`, home: `e2e_h${run}` };
  const boards = { first: `sr-pj-${run}-a`, second: `sr-pj-${run}-b`, away: `sr-pj-${run}-c`, kept: `sr-pj-${run}-d`, bare: `sr-pj-${run}-e` };
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: unknown }[] = [];
  let setId = "";

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const status = (deviceId: string, project: string) =>
    mqtt.ingest(`sr/${deviceId}/up/status`, Buffer.from(JSON.stringify({ deviceId, state: "ONLINE", project })), false);
  const projectOf = async (key: string) => db.project.findUniqueOrThrow({ where: { key } });
  const to = (deviceId: string, topic: string) => sent.filter((one) => one.deviceId === deviceId && one.topic === topic).map((one) => one.payload);

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    mqtt.send = async (topic, deviceId, payload) => {
      sent.push({ topic, deviceId, payload });
    };
    const hash = await hashPassword(PASSWORD);
    const roles = { engineer: "ENGINEER", owner: "USER" } as const;
    for (const [who, role] of Object.entries(roles) as [Who, (typeof roles)[Who]][]) {
      const email = `${who}-pj-${run}@test.local`;
      const phone = role === "USER" ? `09${String(Date.now()).slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    const set = await db.commandSet.create({
      data: { name: `e2e-pj-${run}`, items: { create: [{ position: 0, commandId: "light_on", text: "bật đèn" }] } },
    });
    setId = set.id;
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    const devices = Object.values(boards);
    await db.device.deleteMany({ where: { deviceId: { in: devices } } });
    const projects = await db.project.findMany({ where: { key: { in: Object.values(keys) } }, select: { id: true } });
    await db.project.deleteMany({ where: { key: { in: Object.values(keys) } } });
    await db.commandSet.deleteMany({ where: { id: setId } });
    await db.auditLog.deleteMany({
      where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: [...devices, ...projects.map((one) => one.id), setId] } }] },
    });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("makes a project for a key never seen, named after it, and a waiting board joins it", async () => {
    await status(boards.first, keys.journal);
    const project = await projectOf(keys.journal);
    assert.equal(project.name, keys.journal);
    const row = await db.device.findUniqueOrThrow({ where: { deviceId: boards.first } });
    assert.deepEqual([row.status, row.projectId], ["PENDING", project.id]);
    const listed = await as("engineer").get(`/api/devices?show=pending&project=${project.id}`);
    assert.equal(listed.status, 200, listed.text);
    assert.deepEqual(listed.body.rows.map((one: { deviceId: string }) => one.deviceId), [boards.first]);
    assert.equal(listed.body.rows[0].project.key, keys.journal);
    const counts = await as("engineer").get("/api/devices/counts");
    assert.equal(counts.body.projects.find((one: { id: string }) => one.id === project.id)?.count, 1);
  });

  it("keeps an accepted board in the project it was given, and lets one without a project take the one it reports", async () => {
    await status(boards.kept, keys.journal);
    await status(boards.bare, keys.journal);
    const journal = await projectOf(keys.journal);
    await db.device.update({ where: { deviceId: boards.kept }, data: { status: "ACTIVE" } });
    await db.device.update({ where: { deviceId: boards.bare }, data: { status: "ACTIVE", projectId: null } });
    await status(boards.kept, keys.home);
    await status(boards.bare, keys.home);
    const home = await projectOf(keys.home);
    assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId: boards.kept } })).projectId, journal.id);
    assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId: boards.bare } })).projectId, home.id);
  });

  it("sends the project's command set and volume to each board of a batch as it is taken in", async () => {
    const project = await projectOf(keys.journal);
    const unknownSet = await as("engineer").patch(`/api/projects/${project.id}`).send({ commandSetId: randomUUID() });
    assert.equal(unknownSet.status, 400);
    assert.equal(unknownSet.body.message, "COMMAND_SET_NOT_FOUND");
    const edited = await as("engineer").patch(`/api/projects/${project.id}`).send({ name: "Ghi nhật ký", commandSetId: setId, volumePercent: 55 });
    assert.equal(edited.status, 200, edited.text);
    assert.deepEqual([edited.body.name, edited.body.commandSet?.id, edited.body.volumePercent], ["Ghi nhật ký", setId, 55]);
    await status(boards.second, keys.journal);
    await db.device.updateMany({ where: { deviceId: { in: [boards.first, boards.second] } }, data: { online: true } });
    const res = await as("engineer").post("/api/devices/accept").send({ deviceIds: [boards.first, boards.second] });
    assert.equal(res.status, 200, res.text);
    for (const deviceId of [boards.first, boards.second]) {
      assert.equal(to(deviceId, "commands").length, 1, `${deviceId} got the set`);
      assert.deepEqual(to(deviceId, "cmd").filter((one) => (one as { key?: string }).key === "speak/volume"), [
        { op: "SET_CONFIG", key: "speak/volume", value: 55 },
      ]);
      assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId } })).commandSetId, setId);
    }
  });

  it("takes a batch into another project when the accepter says so", async () => {
    await status(boards.away, keys.journal);
    const home = await projectOf(keys.home);
    const res = await as("engineer").post("/api/devices/accept").send({ deviceIds: [boards.away], projectId: home.id });
    assert.equal(res.status, 200, res.text);
    assert.equal((await db.device.findUniqueOrThrow({ where: { deviceId: boards.away } })).projectId, home.id);
    assert.deepEqual(to(boards.away, "commands"), [], "the other project has no defaults");
    const unknown = await as("engineer").post("/api/devices/accept").send({ deviceIds: [boards.away], projectId: randomUUID() });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.message, "PROJECT_NOT_FOUND");
  });

  it("sends the defaults again to every board of the project, the volume only to boards online", async () => {
    const project = await projectOf(keys.journal);
    await db.device.update({ where: { deviceId: boards.second }, data: { online: false } });
    const res = await as("engineer").post(`/api/projects/${project.id}/apply`);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.commands, [boards.first, boards.second, boards.kept]);
    assert.deepEqual(res.body.offline, [boards.second]);
    assert.ok(res.body.volume.includes(boards.first));
    assert.equal(await db.auditLog.count({ where: { action: "project.apply", subjectId: project.id } }), 1);
    const listed = await as("engineer").get("/api/projects");
    const view = listed.body.find((one: { id: string }) => one.id === project.id);
    assert.deepEqual([view.boards, view.pending], [3, 0]);
  });

  it("shows no project to a USER", async () => {
    await db.device.update({ where: { deviceId: boards.first }, data: { ownerId: users.owner.id } });
    assert.equal((await as("owner").get("/api/projects")).status, 403);
    assert.equal((await as("owner").patch(`/api/projects/${(await projectOf(keys.journal)).id}`).send({ name: "x" })).status, 403);
    const detail = await as("owner").get(`/api/devices/${boards.first}`);
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.body.project, null);
    const counts = await as("owner").get("/api/devices/counts");
    assert.deepEqual(counts.body.projects, []);
    const listed = await as("owner").get(`/api/devices?project=${randomUUID()}`);
    assert.deepEqual(listed.body.rows.map((one: { deviceId: string }) => one.deviceId), [boards.first], "the filter means nothing to a USER");
  });
});
