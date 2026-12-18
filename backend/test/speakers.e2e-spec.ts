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
import { SpeakersService } from "../src/modules/speakers/speakers.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
// A version ahead of the clock, as a board may hold after a host sent one: the next must still be larger.
const HELD_VERSION = 2_000_000_000;

type Who = "engineer" | "owner" | "other";

describe("a board's voice check list on down/speakers (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const boards = { held: `sr-t33a-${run}`, silent: `sr-t33b-${run}`, others: `sr-t33c-${run}`, bench: `sr-t33d-${run}` };
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { deviceId: string; payload: SpeakerSetPayload }[] = [];
  const people: { id: string; code: string; name: string }[] = [];
  let unheard = "";

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
    put: (path: string) => request(app.getHttpServer()).put(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  // People added in one statement share addedAt, so the board's list orders them by random id: compare in code order.
  const byCode = <T extends { id: string }>(speakers: readonly T[]) => [...speakers].sort((a, b) => a.id.localeCompare(b.id));
  const lists = (deviceId: string) =>
    sent.filter((one) => one.deviceId === deviceId).map((one) => ({ ...one.payload, speakers: byCode(one.payload.speakers) }));
  const roster = () => byCode(people.map((one) => ({ id: one.code, name: one.name })));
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
        { deviceId: boards.silent, status: "ACTIVE" },
        { deviceId: boards.others, status: "ACTIVE", ownerId: users.other.id },
        { deviceId: boards.bench, status: "ACTIVE" },
      ],
    });
    const consent = { purposes: ["TRAINING", "SPEAKER_ID"], scope: "Thu và nhận giọng", signedOn: "2026-01-01" };
    for (const name of [`Lan ${run}`, `Minh ${run}`]) {
      const made = await as("engineer").post("/api/speakers").send({ name, consent });
      assert.equal(made.status, 200, made.text);
      people.push({ id: made.body.id as string, code: made.body.code as string, name });
    }
    const learning = await as("engineer")
      .post("/api/speakers")
      .send({ name: `Tư ${run}`, consent: { ...consent, purposes: ["TRAINING"] } });
    assert.equal(learning.status, 200, learning.text);
    unheard = learning.body.id as string;
    await db.deviceRecorder.createMany({
      data: [...people.map((one) => one.id), unheard].map((speakerId) => ({ deviceId: boards.held, speakerId, addedById: users.owner.id })),
    });
    assert.equal(await report(boards.held), true);
    assert.equal(await report(boards.others), true);
    assert.equal(await report(boards.bench), true);
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    const speakerIds = [...people.map((one) => one.id), unheard];
    await db.device.deleteMany({ where: { deviceId: { in: Object.values(boards) } } });
    await db.consent.deleteMany({ where: { speakerId: { in: speakerIds } } });
    await db.speaker.deleteMany({ where: { id: { in: speakerIds } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: [...Object.values(boards), ...speakerIds] } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("keeps the list a board reports and shows it on the board's page", async () => {
    const detail = await as("owner").get(`/api/devices/${boards.held}`);
    assert.equal(detail.status, 200, detail.text);
    assert.equal((detail.body.roster as { version: number }).version, HELD_VERSION);
    assert.ok(detail.body.rosterAt);
  });

  it("sends an owned board its people as the voice check list, keeping the check the board holds", async () => {
    await app.get(SpeakersService).sendPeople(boards.held);
    assert.deepEqual(
      lists(boards.held).at(-1),
      { version: HELD_VERSION + 1, check: true, speakers: roster() },
      "the board's people with a consent to tell voices apart, not what it reported",
    );
    assert.equal(await app.get(SpeakersService).sendPeople(boards.bench), null, "a board with no owner keeps the host's list");
    assert.deepEqual(lists(boards.bench), []);
  });

  it("switches checking off for staff, raising the version past the one the board holds", async () => {
    const res = await as("engineer").put(`/api/devices/${boards.held}/speakers`).send({ check: false, speakers: roster() });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(lists(boards.held).at(-1), { version: HELD_VERSION + 1, check: false, speakers: roster() });
    assert.equal(res.body.version, HELD_VERSION + 1);
  });

  it("lets the board's owner rename and remove its people, and add nobody", async () => {
    const [lan, minh] = people;
    assert.ok(lan && minh);
    const renamed = await as("owner").put(`/api/devices/${boards.held}/speakers`).send({ check: true, speakers: [{ id: lan.code, name: " Lan Anh " }] });
    assert.equal(renamed.status, 200, renamed.text);
    assert.deepEqual(lists(boards.held).at(-1)?.speakers, [{ id: lan.code, name: "Lan Anh" }], "the one left out is dropped");
    assert.equal((await db.speaker.findUniqueOrThrow({ where: { id: lan.id } })).name, "Lan Anh", "a rename is the person's");
    assert.equal(await db.deviceRecorder.count({ where: { deviceId: boards.held, speakerId: minh.id, removedAt: null } }), 0, "a removal takes them off the board's people");
    const kept = await db.deviceRecorder.count({ where: { deviceId: boards.held, speakerId: unheard } });
    assert.equal(kept, 1, "someone off the voice list stays a person of the board");
    const before = lists(boards.held).length;
    const added = await as("owner").put(`/api/devices/${boards.held}/speakers`).send({ check: true, speakers: [{ id: minh.code, name: "Minh" }] });
    assert.equal(added.status, 409);
    assert.equal(added.body.message, "SPEAKER_NEW", "people come only from the board's page");
    const twice = await as("owner")
      .put(`/api/devices/${boards.held}/speakers`)
      .send({
        check: true,
        speakers: [
          { id: lan.code, name: "Lan" },
          { id: lan.code, name: "Lan hai" },
        ],
      });
    assert.equal(twice.status, 400);
    assert.equal(lists(boards.held).length, before, "refused lists send nothing");
  });

  it("keeps the host tools' list on a board with no owner: rename and remove, nobody new", async () => {
    const res = await as("engineer")
      .put(`/api/devices/${boards.bench}/speakers`)
      .send({ check: true, speakers: [{ id: "spk_001", name: " Ba " }] });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(lists(boards.bench).at(-1), { version: HELD_VERSION + 1, check: true, speakers: [{ id: "spk_001", name: "Ba" }] });
    const added = await as("engineer")
      .put(`/api/devices/${boards.bench}/speakers`)
      .send({ check: true, speakers: [{ id: "spk_003", name: "Khách" }] });
    assert.equal(added.status, 409);
    assert.equal(added.body.message, "SPEAKER_NEW");
  });

  it("answers another owner's board as missing and a board with no owner and no report with SPEAKERS_UNKNOWN", async () => {
    const foreign = await as("owner").put(`/api/devices/${boards.others}/speakers`).send({ check: false, speakers: [] });
    assert.equal(foreign.status, 404);
    const silent = await as("engineer").put(`/api/devices/${boards.silent}/speakers`).send({ check: false, speakers: [] });
    assert.equal(silent.status, 409);
    assert.equal(silent.body.message, "SPEAKERS_UNKNOWN");
    assert.deepEqual([...lists(boards.others), ...lists(boards.silent)], []);
  });
});
