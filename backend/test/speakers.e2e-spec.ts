import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import type { SpeakerSetPayload } from "../src/common/generated/speaker_set.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
// A version ahead of the clock, as a board may hold after a host sent one: the next must still be larger.
const HELD_VERSION = 2_000_000_000;

type Who = "engineer" | "owner" | "other";

describe("a board's speaker list on down/speakers (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const boards = { held: `sr-t33a-${run}`, silent: `sr-t33b-${run}`, others: `sr-t33c-${run}` };
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { deviceId: string; payload: SpeakerSetPayload }[] = [];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    put: (path: string) => request(app.getHttpServer()).put(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const lists = (deviceId: string) => sent.filter((one) => one.deviceId === deviceId).map((one) => one.payload);
  const report = (deviceId: string, retained = true) =>
    mqtt.ingest(
      `sr/${deviceId}/up/speakers`,
      Buffer.from(
        JSON.stringify({
          deviceId,
          version: HELD_VERSION,
          check: true,
          speakers: [
            { id: "spk_001", name: "Anh Ba", enrolled: true },
            { id: "spk_002", name: "Chị Tư", enrolled: false },
          ],
        }),
      ),
      retained,
    );

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    mqtt.send = async (topic, deviceId, payload) => {
      if (topic === "speakers") {
        sent.push({ deviceId, payload: payload as SpeakerSetPayload });
      }
    };
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { engineer: "ENGINEER", owner: "USER", other: "USER" };
    for (const [at, [who, role]] of (Object.entries(roles) as [Who, Role][]).entries()) {
      const email = `${who}-t33-${run}@test.local`;
      const phone = role === "USER" ? `07${run.replace(/[^0-9]/g, "7").padEnd(7, "7").slice(0, 7)}${at}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    await db.device.createMany({
      data: [
        { deviceId: boards.held, status: "ACTIVE", ownerId: users.owner.id },
        { deviceId: boards.silent, status: "ACTIVE", ownerId: users.owner.id },
        { deviceId: boards.others, status: "ACTIVE", ownerId: users.other.id },
      ],
    });
    assert.equal(await report(boards.held), true);
    assert.equal(await report(boards.others), true);
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.device.deleteMany({ where: { deviceId: { in: Object.values(boards) } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: Object.values(boards) } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("keeps the list a board reports and shows it on the board's page", async () => {
    const detail = await as("owner").get(`/api/devices/${boards.held}`);
    assert.equal(detail.status, 200, detail.text);
    assert.equal((detail.body.roster as { version: number }).version, HELD_VERSION);
    assert.ok(detail.body.rosterAt);
  });

  it("switches checking off for staff, raising the version past the one the board holds", async () => {
    const people = [
      { id: "spk_001", name: "Anh Ba" },
      { id: "spk_002", name: "Chị Tư" },
    ];
    const res = await as("engineer").put(`/api/devices/${boards.held}/speakers`).send({ check: false, speakers: people });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(lists(boards.held).at(-1), { version: HELD_VERSION + 1, check: false, speakers: people });
    assert.equal(res.body.version, HELD_VERSION + 1);
  });

  it("lets the board's owner rename and remove people, and nothing more", async () => {
    const renamed = await as("owner").put(`/api/devices/${boards.held}/speakers`).send({ check: true, speakers: [{ id: "spk_001", name: " Ba " }] });
    assert.equal(renamed.status, 200, renamed.text);
    assert.deepEqual(lists(boards.held).at(-1)?.speakers, [{ id: "spk_001", name: "Ba" }], "the one left out is dropped");
    const before = lists(boards.held).length;
    const added = await as("owner").put(`/api/devices/${boards.held}/speakers`).send({ check: true, speakers: [{ id: "spk_003", name: "Khách" }] });
    assert.equal(added.status, 409);
    assert.equal(added.body.message, "SPEAKER_NEW");
    const twice = await as("owner")
      .put(`/api/devices/${boards.held}/speakers`)
      .send({ check: true, speakers: [{ id: "spk_001", name: "Ba" }, { id: "spk_001", name: "Ba hai" }] });
    assert.equal(twice.status, 400);
    assert.equal(lists(boards.held).length, before, "refused lists send nothing");
  });

  it("answers another owner's board as missing and a board without a report with SPEAKERS_UNKNOWN", async () => {
    const foreign = await as("owner").put(`/api/devices/${boards.others}/speakers`).send({ check: false, speakers: [] });
    assert.equal(foreign.status, 404);
    const silent = await as("engineer").put(`/api/devices/${boards.silent}/speakers`).send({ check: false, speakers: [] });
    assert.equal(silent.status, 409);
    assert.equal(silent.body.message, "SPEAKERS_UNKNOWN");
    assert.deepEqual([...lists(boards.others), ...lists(boards.silent)], []);
  });
});
