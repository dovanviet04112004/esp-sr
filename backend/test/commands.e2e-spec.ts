import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { commandSetSchema, type CommandSetPayload } from "../src/common/generated/command_set.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
// The cases of host/tests/test_commands.py, against the same default set; e2e runs from backend/, not from its build.
const DEFAULT_SET = JSON.parse(readFileSync(join(process.cwd(), "..", "contracts", "commands", "default_vi.json"), "utf8")) as CommandSetPayload;

type Who = "engineer" | "owner";

describe("command sets and down/commands (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  const run = randomUUID().slice(0, 8);
  const board = `sr-t7-${run}`;
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: CommandSetPayload }[] = [];
  const setIds: string[] = [];
  let realSend: MqttService["send"];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(path).set("Authorization", `Bearer ${users[who].token}`),
    delete: (path: string) => request(app.getHttpServer()).delete(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const create = async (name: string, commands: unknown) => {
    const res = await as("engineer").post("/api/command-sets").send({ name: `${name} ${run}`, commands });
    if (res.status === 200) {
      setIds.push(res.body.id as string);
    }
    return res;
  };
  const refuse = (payload: object) =>
    mqtt.ingest(`sr/${board}/up/event`, Buffer.from(JSON.stringify({ deviceId: board, seq: 7, ...payload })), false);

  before(async () => {
    // With a broker up on this machine the bridge would carry the set, so it stays off as in CI (KEHOACH 10.6); no container
    // speaks here either, so no send waits for a voice (KEHOACH 10.17).
    delete process.env.MQTT_URL;
    delete process.env.VOICE_WORKER_TOKEN;
    void validateEnv();
    // ConfigModule reads the environment when app.module loads, so it loads after MQTT_URL is gone.
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    realSend = mqtt.send.bind(mqtt);
    mqtt.send = async (topic, deviceId, payload) => {
      sent.push({ topic, deviceId, payload: payload as CommandSetPayload });
    };
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { engineer: "ENGINEER", owner: "USER" };
    for (const [who, role] of Object.entries(roles) as [Who, Role][]) {
      const email = `${who}-t7-${run}@test.local`;
      const user = await db.user.create({ data: { email, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    await db.device.create({ data: { deviceId: board, status: "ACTIVE", ownerId: users.owner.id } });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.device.deleteMany({ where: { deviceId: board } });
    await db.commandSet.deleteMany({ where: { id: { in: setIds } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("takes the default set as it is", async () => {
    const res = await create("default", DEFAULT_SET.commands);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(
      (res.body.commands as { id: string; text: string; response: string | null }[]).map(({ id, text, response }) => ({
        id,
        text,
        ...(response ? { response } : {}),
      })),
      DEFAULT_SET.commands,
    );
  });

  it("refuses a set outside the schema and says where", async () => {
    const res = await create("schema", [{ id: "Bat_Den", text: "bật đèn" }]);
    assert.equal(res.status, 400);
    assert.equal(res.body.message, "VALIDATION_FAILED");
    assert.deepEqual(res.body.fields, ["commands.0.id"]);
  });

  it("refuses two commands with one id, naming both lines", async () => {
    const res = await create("same id", [
      { id: "den", text: "bật đèn" },
      { id: "den", text: "tắt đèn" },
    ]);
    assert.equal(res.body.message, "COMMAND_REPEATED");
    assert.deepEqual(res.body.fields, ["commands.0.id", "commands.1.id"]);
  });

  it("refuses one line written two ways", async () => {
    const res = await create("same line", [
      { id: "bat_den", text: "bật đèn" },
      { id: "mo_den", text: "Bật  Đèn ".normalize("NFD") },
    ]);
    assert.equal(res.body.message, "COMMAND_REPEATED");
    assert.deepEqual(res.body.fields, ["commands.0.text", "commands.1.text"]);
  });

  it("keeps lines that differ only in tone as two commands", async () => {
    const res = await create("tones", [
      { id: "bat_den", text: "bật đèn" },
      { id: "bat_den_2", text: "bất đèn" },
    ]);
    assert.equal(res.status, 200, res.text);
  });

  it("sends the set retained with the time of the send as version, newer on every send", async () => {
    const before = Math.floor(Date.now() / 1000);
    const first = await as("engineer").post(`/api/command-sets/${setIds[0]}/send`).send({ deviceIds: [board, `sr-none-${run}`] });
    assert.equal(first.status, 200, first.text);
    assert.deepEqual(first.body.sent, [board]);
    const again = await as("engineer").post(`/api/command-sets/${setIds[0]}/send`).send({ deviceIds: [board] });
    assert.equal(again.status, 200);
    const [one, two] = sent.filter((message) => message.deviceId === board);
    assert.ok(one && two);
    assert.equal(one.topic, "commands");
    assert.ok(one.payload.version >= before);
    assert.ok(two.payload.version > one.payload.version, "a resend within the same second is still new to the board");
    assert.deepEqual(one.payload.commands, DEFAULT_SET.commands);
    assert.equal(commandSetSchema.safeParse(two.payload).success, true);
    const device = await as("owner").get(`/api/devices/${board}`);
    assert.equal(device.body.commandSet.id, setIds[0]);
    assert.equal(device.body.commandsVersion, two.payload.version);
  });

  it("records the board's refusal and nothing else it reports", async () => {
    await refuse({ kind: "ERROR", code: "FRAME_GAP" });
    assert.equal((await db.device.findUnique({ where: { deviceId: board } }))?.commandsRefusal, null);
    await refuse({ kind: "ERROR", code: "COMMANDS_INVALID", commandId: "mo_den" });
    assert.equal((await db.device.findUnique({ where: { deviceId: board } }))?.commandsRefusal, "COMMANDS_INVALID:mo_den");
  });

  it("marks the boards of an edited set behind until the new edit reaches them", async () => {
    const renamed = await as("engineer").patch(`/api/command-sets/${setIds[0]}`).send({ note: `ghi chú ${run}` });
    assert.equal(renamed.body.behindCount, 0, "a new name or note leaves the boards as they are");
    const edited = await as("engineer")
      .patch(`/api/command-sets/${setIds[0]}`)
      .send({ commands: [...DEFAULT_SET.commands, { id: "bat_tivi", text: "bật ti vi" }] });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.body.behindCount, 1);
    assert.equal((await as("owner").get(`/api/devices/${board}`)).body.commandsBehind, true);
    const res = await as("engineer").post(`/api/command-sets/${setIds[0]}/send-behind`);
    assert.deepEqual(res.body.sent, [board]);
    const device = (await as("owner").get(`/api/devices/${board}`)).body;
    assert.equal(device.commandsBehind, false);
    assert.equal(device.commandsRefusal, null);
  });

  it("keeps a set a board uses, a name another set holds, and every route from a USER", async () => {
    assert.equal((await as("engineer").delete(`/api/command-sets/${setIds[0]}`)).body.message, "COMMAND_SET_IN_USE");
    assert.equal((await create("default", [{ id: "a", text: "a" }])).body.message, "COMMAND_SET_NAME_TAKEN");
    assert.equal((await as("owner").get("/api/command-sets")).status, 403);
    assert.equal((await as("owner").post(`/api/command-sets/${setIds[0]}/send`).send({ deviceIds: [board] })).status, 403);
    assert.equal((await as("engineer").delete(`/api/command-sets/${setIds[1]}`)).status, 204);
    setIds.splice(1, 1);
  });

  it("answers BROKER_DOWN when the bridge cannot carry the set", async () => {
    mqtt.send = realSend;
    const res = await as("engineer").post(`/api/command-sets/${setIds[0]}/send`).send({ deviceIds: [board] });
    assert.equal(res.status, 503);
    assert.equal(res.body.message, "BROKER_DOWN");
  });
});
