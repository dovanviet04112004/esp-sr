import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { JwtService } from "@nestjs/jwt";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import type { BoardTicketPayload } from "../src/common/generated/board_ticket.js";
import { TOPICS } from "../src/common/generated/topics.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { MqttService } from "../src/modules/mqtt/mqtt.service.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const MS_PER_DAY = 86_400_000;

type Who = "engineer" | "owner" | "other";

function boardName(): string {
  return `sr-${randomBytes(6).toString("hex")}`;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("each board's own broker ticket and the login EMQX asks about (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let mqtt: MqttService;
  let batch: string;
  let secret: string;
  const run = randomUUID().slice(0, 8);
  const boards = { taken: boardName(), waiting: boardName(), renewed: boardName(), reset: boardName(), owned: boardName(), fresh: boardName() };
  const users = {} as Record<Who, { id: string; token: string }>;
  const sent: { topic: string; deviceId: string; payload: BoardTicketPayload }[] = [];

  const as = (who: Who) => ({
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const login = async (username: string, password: string, clientid = username): Promise<string> => {
    const res = await request(app.getHttpServer()).post("/api/mqtt/auth").send({ username, password, clientid });
    assert.equal(res.status, 200, res.text);
    return res.body.result as string;
  };
  const tickets = (deviceId: string) => sent.filter((one) => one.topic === "ticket" && one.deviceId === deviceId).map((one) => one.payload.token);
  const online = (deviceId: string) =>
    mqtt.ingest(`sr/${deviceId}/up/status`, Buffer.from(JSON.stringify({ deviceId, state: "ONLINE" })), false);

  before(async () => {
    const env = validateEnv();
    assert.ok(env.BOARD_BATCH_TOKENS[0], "this suite needs a batch token in BOARD_BATCH_TOKENS");
    batch = env.BOARD_BATCH_TOKENS[0];
    secret = env.BOARD_TICKET_SECRET;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    mqtt = app.get(MqttService);
    // The real send checks each payload against its topic's schema before it leaves; so does this one.
    mqtt.send = async (topic, deviceId, payload) => {
      const checked = TOPICS[topic].schema.safeParse(payload);
      if (!checked.success) {
        throw new Error(`${topic} off its schema: ${checked.error.message}`);
      }
      sent.push({ topic, deviceId, payload: payload as BoardTicketPayload });
    };
    const hash = await hashPassword(PASSWORD);
    const roles = { engineer: "ENGINEER", owner: "USER", other: "USER" } as const;
    for (const [who, role] of Object.entries(roles) as [Who, (typeof roles)[Who]][]) {
      const email = `${who}-tk-${run}@test.local`;
      const phone = role === "USER" ? `09${String(Date.now() + Object.keys(users).length).slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    await db.device.createMany({
      data: [
        { deviceId: boards.taken, status: "PENDING", online: true },
        { deviceId: boards.waiting, status: "PENDING", online: false },
        { deviceId: boards.renewed, status: "ACTIVE", online: true },
        { deviceId: boards.reset, status: "ACTIVE", online: true },
        { deviceId: boards.owned, status: "ACTIVE", online: true, ownerId: users.owner.id },
      ],
    });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    const devices = Object.values(boards);
    await db.device.deleteMany({ where: { deviceId: { in: devices } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: devices } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("ignores every name that is not a board's, and passwords that are neither a ticket nor a batch token", async () => {
    assert.equal(await login("svc-api", batch), "ignore");
    assert.equal(await login("srhost", batch), "ignore");
    assert.equal(await login("sr-+/#", batch), "ignore");
    assert.equal(await login(boards.renewed.toUpperCase(), batch), "ignore");
    assert.equal(await login(boards.renewed, "a-password-of-the-broker-table"), "ignore");
  });

  it("lets the batch token in for a board unknown or waiting, under its own client id only", async () => {
    assert.equal(await login(boards.fresh, batch), "allow");
    await online(boards.fresh);
    const fresh = await db.device.findUniqueOrThrow({ where: { deviceId: boards.fresh } });
    assert.equal(fresh.status, "PENDING", "an unknown board that speaks waits to be taken in");
    assert.deepEqual(tickets(boards.fresh), [], "and gets no ticket while it waits");
    assert.equal(await login(boards.waiting, batch), "allow");
    assert.equal(await login(boards.waiting, batch, boards.fresh), "deny");
    assert.equal(await login(boards.renewed, batch), "allow", "taken in, never on a ticket yet");
  });

  it("sends a ticket as an online board is taken in, keeps only its sha256, and closes the batch token behind it", async () => {
    const res = await as("engineer").post("/api/devices/accept").send({ deviceIds: [boards.taken, boards.waiting] });
    assert.equal(res.status, 200, res.text);
    const [token] = tickets(boards.taken);
    assert.ok(token, "the online board got a ticket");
    assert.deepEqual(tickets(boards.waiting), [], "an offline board waits for its ONLINE");
    const row = await db.device.findUniqueOrThrow({ where: { deviceId: boards.taken } });
    assert.equal(row.ticketHash, sha256(token));
    assert.ok(!Object.values(row).includes(token), "the ticket itself is never stored");
    assert.equal(row.ticketUsedAt, null);
    assert.equal(await login(boards.taken, batch), "allow", "still on the batch token until the ticket logs in");
    assert.equal(await login(boards.taken, token), "allow");
    assert.ok((await db.device.findUniqueOrThrow({ where: { deviceId: boards.taken } })).ticketUsedAt);
    assert.equal(await login(boards.taken, batch), "deny");
    assert.equal(await login(boards.taken, token, boards.fresh), "deny");
    await online(boards.taken);
    assert.equal(tickets(boards.taken).length, 1, "a board on a good ticket gets no other");
  });

  it("offers the recovery app no ticket, and the firmware it boots one", async () => {
    const say = (fw: string) =>
      mqtt.ingest(`sr/${boards.waiting}/up/status`, Buffer.from(JSON.stringify({ deviceId: boards.waiting, state: "ONLINE", fw })), false);
    const before = tickets(boards.waiting).length;
    await say("recovery-0.1.0");
    assert.equal(tickets(boards.waiting).length, before);
    await say("0.1.7");
    assert.equal(tickets(boards.waiting).length, before + 1);
  });

  it("denies a ticket under another board's name, a forged one, and one signed with another key", async () => {
    const [token] = tickets(boards.taken);
    assert.ok(token);
    assert.equal(await login(boards.renewed, token), "deny");
    const [head = "", body = "", seal = ""] = token.split(".");
    assert.equal(await login(boards.taken, `${head}.${body}.${seal.startsWith("A") ? "B" : "A"}${seal.slice(1)}`), "deny");
    const other = new JwtService().sign({ sub: boards.taken, jti: randomUUID() }, { secret: "x".repeat(40), expiresIn: 3600, algorithm: "HS256" });
    assert.equal(await login(boards.taken, other), "deny");
  });

  it("denies a ticket past its end, even one whose sha256 the board holds", async () => {
    const ended = new JwtService().sign({ sub: boards.taken, jti: randomUUID(), exp: Math.floor(Date.now() / 1000) - 60 }, { secret, algorithm: "HS256" });
    const was = await db.device.findUniqueOrThrow({ where: { deviceId: boards.taken } });
    await db.device.update({ where: { deviceId: boards.taken }, data: { prevTicketHash: sha256(ended) } });
    assert.equal(await login(boards.taken, ended), "deny");
    await db.device.update({ where: { deviceId: boards.taken }, data: { prevTicketHash: was.prevTicketHash } });
  });

  it("renews a ticket near its end as the board comes online, and keeps the one in use good until the new one logs in", async () => {
    await online(boards.renewed);
    const [first] = tickets(boards.renewed);
    assert.ok(first);
    assert.equal(await login(boards.renewed, first), "allow");
    await db.device.update({ where: { deviceId: boards.renewed }, data: { ticketExpiresAt: new Date(Date.now() + MS_PER_DAY) } });
    await online(boards.renewed);
    const [, second] = tickets(boards.renewed);
    assert.ok(second, "a ticket a day from its end is renewed");
    assert.equal(await login(boards.renewed, first), "allow", "the older still opens while the board switches");
    await online(boards.renewed);
    const [, , third] = tickets(boards.renewed);
    assert.ok(third, "a board back on the older ticket is offered again");
    assert.equal(await login(boards.renewed, first), "allow", "and the ticket it holds still opens");
    assert.equal(await login(boards.renewed, second), "deny", "a ticket it never logged in with is gone");
    assert.equal(await login(boards.renewed, third), "allow");
    assert.equal(await login(boards.renewed, first), "deny", "the switch is over");
    await online(boards.renewed);
    assert.equal(tickets(boards.renewed).length, 3);
  });

  it("takes a ticket away for staff only: the board waits again, its ticket fails and the batch token opens", async () => {
    await online(boards.reset);
    const [token] = tickets(boards.reset);
    assert.ok(token);
    assert.equal(await login(boards.reset, token), "allow");
    assert.equal((await as("owner").post(`/api/devices/${boards.reset}/ticket/reset`)).status, 403);
    const res = await as("engineer").post(`/api/devices/${boards.reset}/ticket/reset`);
    assert.equal(res.status, 200, res.text);
    assert.equal(typeof res.body.closed, "boolean");
    const row = await db.device.findUniqueOrThrow({ where: { deviceId: boards.reset } });
    assert.equal(row.status, "PENDING");
    assert.deepEqual([row.ticketHash, row.prevTicketHash, row.ticketUsedAt], [null, null, null]);
    assert.equal(await login(boards.reset, token), "deny");
    assert.equal(await login(boards.reset, batch), "allow");
    assert.equal(await db.auditLog.count({ where: { action: "device.ticket_reset", subjectId: boards.reset } }), 1);
    assert.equal((await as("engineer").post(`/api/devices/${boardName()}/ticket/reset`)).status, 404);
  });

  it("keeps the voices of a board taken back in by the owner it had, and hands it over to a new one", async () => {
    const owned = { deviceId: boards.owned };
    assert.equal((await as("engineer").post(`/api/devices/${boards.owned}/ticket/reset`)).status, 200);
    const before = await db.deviceOwnership.count({ where: owned });
    assert.equal((await as("engineer").post("/api/devices/accept").send({ deviceIds: [boards.owned] })).status, 200);
    assert.equal(await db.deviceOwnership.count({ where: owned }), before, "same owner, no hand-over");
    assert.equal((await as("engineer").post(`/api/devices/${boards.owned}/ticket/reset`)).status, 200);
    const res = await as("engineer").post("/api/devices/accept").send({ deviceIds: [boards.owned], ownerId: users.other.id });
    assert.equal(res.status, 200, res.text);
    assert.equal(await db.deviceOwnership.count({ where: owned }), before + 1, "a new owner is a hand-over");
    assert.equal(tickets(boards.owned).length, 2, "each acceptance of the online board sent a ticket");
  });

  it("answers 404 to a question that came through the proxy", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/mqtt/auth")
      .set("X-Forwarded-For", "203.0.113.7")
      .send({ username: boards.fresh, password: batch, clientid: boards.fresh });
    assert.equal(res.status, 404);
  });
});
