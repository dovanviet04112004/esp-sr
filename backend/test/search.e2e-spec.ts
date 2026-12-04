import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";

const PASSWORD = "mot-mat-khau-thu-dai";
// One more than a kind shows, so the list behind it must be offered.
const MANY = 6;

type Who = "admin" | "engineer" | "owner" | "other";
interface Reply {
  hits: { kind: string; id: string; title: string; detail: string; href: string }[];
  more: { kind: string; href: string }[];
}

describe("the top bar's record search (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  const run = randomUUID().slice(0, 8);
  const users = {} as Record<Who, { id: string; token: string }>;
  const boards: string[] = [];
  const setIds: string[] = [];

  const find = async (who: Who, q: string): Promise<Reply> => {
    const res = await request(app.getHttpServer()).get(`/api/search?q=${encodeURIComponent(q)}`).set("Authorization", `Bearer ${users[who].token}`);
    assert.equal(res.status, 200, res.text);
    return res.body as Reply;
  };
  const ofKind = (reply: Reply, kind: string) => reply.hits.filter((hit) => hit.kind === kind);

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    const hash = await hashPassword(PASSWORD);
    const people: Record<Who, [Role, string]> = {
      admin: ["ADMIN", "Quản trị"],
      engineer: ["ENGINEER", "Kỹ sư"],
      owner: ["USER", "Nguyễn Văn Câu"],
      other: ["USER", "Trần Thị Khác"],
    };
    for (const [at, [who, [role, name]]] of (Object.entries(people) as [Who, [Role, string]][]).entries()) {
      const email = `${who}-t28-${run}@test.local`;
      const phone = role === "USER" ? `08${String(Date.now()).slice(-7)}${at}` : null;
      const user = await db.user.create({ data: { email, phone, name: `${name} ${run}`, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    for (let at = 0; at < MANY; at += 1) {
      const deviceId = `sr-t28o${at}-${run}`;
      boards.push(deviceId);
      await db.device.create({ data: { deviceId, name: `Phòng khách ${run} ${at}`, status: "ACTIVE", ownerId: users.owner.id } });
    }
    const foreign = `sr-t28x-${run}`;
    boards.push(foreign);
    await db.device.create({ data: { deviceId: foreign, name: `Phòng khách ${run} lạ`, status: "ACTIVE", ownerId: users.other.id } });
    const set = await db.commandSet.create({ data: { name: `Câu lệnh bếp ${run}` } });
    setIds.push(set.id);
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.device.deleteMany({ where: { deviceId: { in: boards } } });
    await db.commandSet.deleteMany({ where: { id: { in: setIds } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("folds marks, so 'cau' finds 'Câu', and shows each kind only to the roles whose pages hold it", async () => {
    const admin = await find("admin", `cau ${run}`);
    assert.deepEqual(ofKind(admin, "account").map((hit) => hit.title), [`Nguyễn Văn Câu ${run}`]);
    assert.equal(ofKind(admin, "account")[0]?.href, `/users?q=${encodeURIComponent(`owner-t28-${run}@test.local`)}`);
    const lists = await find("engineer", `cau lenh bep ${run}`);
    assert.deepEqual(ofKind(lists, "commandSet").map((hit) => hit.href), [`/command-sets/${setIds[0]}`]);
    assert.deepEqual(ofKind(lists, "account"), [], "accounts are ADMIN's");
    const user = await find("owner", `cau lenh bep ${run}`);
    assert.deepEqual(ofKind(user, "commandSet"), [], "command sets are staff's");
  });

  it("caps a kind at five, best match first, and offers its list with the term", async () => {
    const staff = await find("engineer", `phong khach ${run}`);
    assert.equal(ofKind(staff, "board").length, 5);
    assert.deepEqual(staff.more, [{ kind: "board", href: `/devices?q=${encodeURIComponent(`phong khach ${run}`)}` }]);
    assert.ok(ofKind(staff, "board").every((hit) => hit.href.startsWith("/devices/sr-t28")));
    assert.ok(ofKind(staff, "board")[0]?.detail.includes(`Nguyễn Văn Câu ${run}`), "staff see whose board it is");
  });

  it("finds a USER only their own boards, and answers nothing to a single letter", async () => {
    const own = await find("owner", `phong khach ${run} la`);
    assert.deepEqual(ofKind(own, "board"), [], "another owner's board stays hidden");
    const mine = await find("owner", `sr-t28o0-${run}`);
    assert.deepEqual(ofKind(mine, "board").map((hit) => hit.id), [`sr-t28o0-${run}`]);
    assert.equal(ofKind(mine, "board")[0]?.detail, `sr-t28o0-${run}`, "a user is not shown owners");
    assert.deepEqual(await find("owner", "p"), { hits: [], more: [] });
  });
});
