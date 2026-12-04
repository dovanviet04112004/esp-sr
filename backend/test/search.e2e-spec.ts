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
  hits: {
    kind: string;
    id: string;
    title: string;
    detail: string;
    href: string;
    at?: string;
    chain?: { chain: string; step: number; steps: number };
  }[];
  more: { kind: string; href: string }[];
}

describe("the top bar's record search (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  const run = randomUUID().slice(0, 8);
  const users = {} as Record<Who, { id: string; token: string }>;
  const boards: string[] = [];
  const setIds: string[] = [];
  const jobIds: string[] = [];
  const chainIds: string[] = [];
  const model = `t28model${run}`;
  const runFolder = `20261204_t28${run}_1f2e3d`;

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
    // Made finished, so the worker running beside the suite never claims them.
    const done = { group: "t28", status: "DONE" } as const;
    const chain = await db.chain.create({ data: { ...done, chain: model, run: `/repo/ml/artifacts/${model}/runs/${runFolder}` } });
    chainIds.push(chain.id);
    for (const [step, name] of ["features", "train"].entries()) {
      const newRuns = name === "train" ? [`${model}/runs/${runFolder}`] : [];
      const job = await db.job.create({ data: { ...done, goal: `${model}-${name}`, chainId: chain.id, step, newRuns } });
      jobIds.push(job.id);
    }
    for (let at = 0; at < MANY; at += 1) {
      jobIds.push((await db.job.create({ data: { ...done, goal: `t28many${run}-check-${at}` } })).id);
      chainIds.push((await db.chain.create({ data: { ...done, chain: `t28many${run}` } })).id);
    }
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.job.deleteMany({ where: { id: { in: jobIds } } });
    await db.chain.deleteMany({ where: { id: { in: chainIds } } });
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

  it("finds a job by its goal, the head of its id and the run it made, with its step of a training run", async () => {
    const [features, train] = jobIds;
    const byGoal = await find("engineer", `${model}-train`);
    assert.deepEqual(
      ofKind(byGoal, "job").map(({ kind, id, title, detail, href, chain }) => ({ kind, id, title, detail, href, chain })),
      [{ kind: "job", id: train, title: `${model}-train`, detail: runFolder, href: `/jobs/${train}`, chain: { chain: model, step: 1, steps: 2 } }],
    );
    assert.ok(!Number.isNaN(Date.parse(ofKind(byGoal, "job")[0]?.at ?? "")), "a job carries when it was made");
    const byId = await find("admin", features!.slice(0, 13).toUpperCase());
    assert.deepEqual(ofKind(byId, "job").map((hit) => hit.id), [features]);
    assert.equal(ofKind(byId, "job")[0]?.detail, "", "a step that made no run shows none");
    const byRun = await find("engineer", runFolder);
    assert.deepEqual(ofKind(byRun, "job").map((hit) => hit.id), [train]);
  });

  it("finds a training run by the head of its id, its model and its run path", async () => {
    const [chain] = chainIds;
    const byModel = await find("engineer", model);
    assert.deepEqual(
      ofKind(byModel, "trainingRun").map(({ kind, id, title, detail, href }) => ({ kind, id, title, detail, href })),
      [{ kind: "trainingRun", id: chain, title: model, detail: runFolder, href: `/training/${chain}` }],
    );
    assert.ok(!Number.isNaN(Date.parse(ofKind(byModel, "trainingRun")[0]?.at ?? "")), "a training run carries its date");
    assert.equal(ofKind(byModel, "job").length, 2, "both steps hold the model in their goal");
    const byId = await find("admin", chain!.slice(0, 13));
    assert.deepEqual(ofKind(byId, "trainingRun").map((hit) => hit.id), [chain]);
    const byPath = await find("engineer", `artifacts/${model}/runs`);
    assert.deepEqual(ofKind(byPath, "trainingRun").map((hit) => hit.id), [chain]);
  });

  it("caps jobs and training runs at five each and offers their lists with the term", async () => {
    const term = `t28many${run}`;
    const staff = await find("admin", term);
    assert.equal(ofKind(staff, "job").length, 5);
    assert.equal(ofKind(staff, "trainingRun").length, 5);
    assert.ok(ofKind(staff, "job").every((hit) => hit.chain === undefined), "a job outside a training run names no step");
    assert.deepEqual(staff.more, [
      { kind: "job", href: `/jobs?q=${encodeURIComponent(term)}` },
      { kind: "trainingRun", href: `/training?q=${encodeURIComponent(term)}` },
    ]);
  });

  it("finds a USER no job or training run, and a term matching nothing finds none", async () => {
    for (const term of [model, runFolder, `t28many${run}`]) {
      const user = await find("owner", term);
      assert.deepEqual([...ofKind(user, "job"), ...ofKind(user, "trainingRun")], [], `jobs and training runs are staff's: ${term}`);
      assert.deepEqual(user.more, [], `no list offered to a USER: ${term}`);
    }
    assert.deepEqual(await find("engineer", `t28none${run}`), { hits: [], more: [] });
  });
});
