import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";

const PASSWORD = "mot-mat-khau-thu-dai";
// The lowest limits the schema allows, so the suite reaches them in a few hundred milliseconds.
const ACCOUNT_PER_MINUTE = 60;
const HEAVY_PER_MINUTE = 5;
const WINDOW_S = 60;
// The suite needs this many seconds inside one counting window, or a count restarts halfway.
const WINDOW_ROOM_S = 10;

type Who = "busy" | "calm";

describe("requests per account per minute, heavy routes apart (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  const run = randomUUID().slice(0, 8);
  const users = {} as Record<Who, { id: string; token: string }>;
  const get = (who: Who, path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`);

  before(async () => {
    process.env.RATE_ACCOUNT_PER_MINUTE = String(ACCOUNT_PER_MINUTE);
    process.env.RATE_HEAVY_PER_MINUTE = String(HEAVY_PER_MINUTE);
    void validateEnv();
    // Imported once the env above is set: the config reads it as the module loads.
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    const hash = await hashPassword(PASSWORD);
    const roles: Record<Who, Role> = { busy: "ENGINEER", calm: "ENGINEER" };
    for (const [who, role] of Object.entries(roles) as [Who, Role][]) {
      const email = `${who}-rate-${run}@test.local`;
      const user = await db.user.create({ data: { email, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    const intoWindow = (Date.now() / 1000) % WINDOW_S;
    if (intoWindow > WINDOW_S - WINDOW_ROOM_S) {
      await new Promise((resolve) => setTimeout(resolve, (WINDOW_S - intoWindow) * 1000 + 100));
    }
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.session.deleteMany({ where: { userId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("serves an account its minute's worth, then answers RATE_LIMITED with Retry-After while other accounts go on", async () => {
    for (let k = 0; k < ACCOUNT_PER_MINUTE; k += 1) {
      const res = await get("busy", "/api/auth/me");
      assert.equal(res.status, 200, `request ${k + 1} of the minute: ${res.text}`);
    }
    const refused = await get("busy", "/api/auth/me");
    assert.deepEqual([refused.status, refused.body.message], [429, "RATE_LIMITED"]);
    const wait = Number(refused.headers["retry-after"]);
    assert.ok(wait >= 1 && wait <= WINDOW_S, `Retry-After ${refused.headers["retry-after"]} names the seconds left of the minute`);
    assert.equal((await get("calm", "/api/auth/me")).status, 200, "one account's flood costs no other account");
  });

  it("counts each heavy route apart, so its limit stops it while the account's other requests still pass", async () => {
    for (let k = 0; k < HEAVY_PER_MINUTE; k += 1) {
      assert.equal((await get("calm", "/api/search?q=board")).status, 200);
    }
    const refused = await get("calm", "/api/search?q=board");
    assert.deepEqual([refused.status, refused.body.message], [429, "RATE_LIMITED"]);
    assert.equal((await get("calm", "/api/auth/me")).status, 200);
  });

  it("leaves callers without a token to Traefik", async () => {
    for (let k = 0; k <= ACCOUNT_PER_MINUTE; k += 1) {
      assert.equal((await request(app.getHttpServer()).get("/api/health")).status, 200);
    }
  });
});
