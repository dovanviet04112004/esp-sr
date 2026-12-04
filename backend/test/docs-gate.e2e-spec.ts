import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { DOCS_COOKIE } from "../src/modules/auth/auth.types.js";
import { hashPassword } from "../src/modules/auth/password.js";

const PASSWORD = "mot-mat-khau-thu-dai";

describe("the reference behind API_DOCS=admin (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  const run = randomUUID().slice(0, 8);
  const ids: string[] = [];
  let adminToken = "";
  let engineerToken = "";

  before(async () => {
    process.env.API_DOCS = "admin";
    void validateEnv();
    // ConfigModule reads the environment when app.module loads, so it loads after API_DOCS is set.
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    const hash = await hashPassword(PASSWORD);
    for (const role of ["ADMIN", "ENGINEER"] as const) {
      const email = `docs-${role.toLowerCase()}-${run}@test.local`;
      ids.push((await db.user.create({ data: { email, name: role, role, passwordHash: hash } })).id);
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      if (role === "ADMIN") {
        adminToken = res.body.accessToken as string;
      } else {
        engineerToken = res.body.accessToken as string;
      }
    }
  });

  after(async () => {
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("answers the page and its JSON as a route that does not exist", async () => {
    for (const path of ["/api/docs", "/api/docs/json"]) {
      const res = await request(app.getHttpServer()).get(path);
      assert.equal(res.status, 404, path);
      assert.equal(res.body.message, "ROUTE_NOT_FOUND");
    }
  });

  it("lets only an ADMIN take a pass", async () => {
    const res = await request(app.getHttpServer()).post("/api/auth/docs-pass").set("Authorization", `Bearer ${engineerToken}`);
    assert.equal(res.status, 403);
  });

  it("trades a pass, once, for a session that reads the reference without trying calls", async () => {
    const issued = await request(app.getHttpServer()).post("/api/auth/docs-pass").set("Authorization", `Bearer ${adminToken}`);
    const pass = issued.body.pass as string;
    const opened = await request(app.getHttpServer()).get(`/api/docs?pass=${pass}`);
    assert.equal(opened.status, 303);
    const raw = (opened.headers["set-cookie"] as unknown as string[]).find((line) => line.startsWith(`${DOCS_COOKIE}=`)) ?? "";
    assert.match(raw, /HttpOnly/);
    const json = await request(app.getHttpServer()).get("/api/docs/json").set("Cookie", raw.split(";")[0] ?? "");
    assert.equal(json.status, 200);
    assert.ok(json.body.paths["/api/users"]);
    const init = await request(app.getHttpServer()).get("/api/docs/swagger-ui-init.js").set("Cookie", raw.split(";")[0] ?? "");
    assert.match(init.text, /"supportedSubmitMethods":\s*\[\]/);
    assert.equal((await request(app.getHttpServer()).get(`/api/docs?pass=${pass}`)).status, 404);
  });
});
