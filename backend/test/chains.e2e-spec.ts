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
const MS_PER_HOUR = 3_600_000;
const RUN_PATH = "/repo/ml/artifacts/wake/runs/20261204_t10";

type Who = "engineer" | "user";
interface Step {
  id: string;
  goal: string;
  status: string;
  reason: string | null;
  params: string[];
  needs: string[];
}

describe("chains of make goals on one worker (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  const run = randomUUID().slice(0, 8);
  const users = {} as Record<Who, { id: string; token: string }>;
  const workers = { live: `t10-live-${run}`, gone: `t10-gone-${run}` };
  const goal = (name: string) => `${name}-${run}`;
  const chainName = `wake-${run}`;
  const made: string[] = [];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const start = async (params: string[] = []) => {
    const res = await as("engineer").post("/api/chains").send({ chain: chainName, params });
    assert.equal(res.status, 201, res.text);
    made.push(res.body.id as string);
    return res.body as { id: string; status: string; stepRows: Step[] };
  };
  const steps = async (id: string) => ((await as("engineer").get(`/api/chains/${id}`)).body as { stepRows: Step[] }).stepRows;
  const settle = (id: string) => db.$executeRaw`SELECT settle_chain(${id})`;

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [["engineer", "ENGINEER"], ["user", "USER"]] as [Who, Role][]) {
      const email = `${who}-t10c-${run}@test.local`;
      const phone = role === "USER" ? `06${String(Date.now()).slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    const goals = ["features", "train", "deploy"].map((name) => ({ goal: goal(name), group: "wake", description: name, gpu: name === "train", params: ["ROW"] }));
    const chain = {
      chain: chainName,
      group: "wake",
      description: "Wake to the .espdl of one row",
      params: ["SET", "ROW"],
      steps: [{ goal: goal("features") }, { goal: goal("train"), run: "makes" }, { goal: goal("deploy"), run: "takes", needs: ["ROW"] }],
    };
    await db.worker.create({ data: { name: workers.live, gpu: true, commit: "abc", goals, chains: [chain], beatAt: new Date() } });
    await db.worker.create({
      data: { name: workers.gone, gpu: true, commit: "abc", goals, chains: [{ ...chain, chain: `old-${run}` }], beatAt: new Date(Date.now() - MS_PER_HOUR) },
    });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.chain.deleteMany({ where: { id: { in: made } } });
    await db.worker.deleteMany({ where: { name: { in: Object.values(workers) } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: made } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("offers a live worker's chains and queues each step, the deploy waiting for its row", async () => {
    const offered = ((await as("engineer").get("/api/chains/catalogue")).body as { chain: string; gpu: boolean; workers: string[] }[]).filter((one) =>
      one.chain.endsWith(run),
    );
    assert.deepEqual(offered.map((one) => [one.chain, one.gpu, one.workers]), [[chainName, true, [workers.live]]]);
    const gone = await as("engineer").post("/api/chains").send({ chain: `old-${run}` });
    assert.equal(gone.status, 409);
    assert.equal(gone.body.message, "CHAIN_UNAVAILABLE");
    assert.equal((await as("engineer").post("/api/chains").send({ chain: chainName, params: ["RUN=/x"] })).status, 400, "the run is the chain's own");
    const chain = await start(["SET=train.epochs=5"]);
    assert.equal(chain.status, "QUEUED");
    assert.deepEqual(chain.stepRows.map((one) => [one.status, one.needs]), [["QUEUED", []], ["QUEUED", []], ["WAITING", ["ROW"]]]);
    assert.equal(await db.auditLog.count({ where: { action: "chain.create", subjectId: chain.id } }), 1);
  });

  it("takes the value a step waits for and refuses one nobody waits for", async () => {
    const chain = await start();
    const loose = await as("engineer").post(`/api/chains/${chain.id}/values`).send({ params: ["TH=5"] });
    assert.equal(loose.body.message, "VALUE_NOT_NEEDED");
    const given = await as("engineer").post(`/api/chains/${chain.id}/values`).send({ params: ["ROW=kl"] });
    assert.equal(given.status, 200, given.text);
    const last = (given.body.stepRows as Step[])[2];
    assert.deepEqual([last?.status, last?.params, last?.needs], ["QUEUED", ["ROW=kl"], []]);
    assert.deepEqual(given.body.params, ["ROW=kl"]);
  });

  it("runs again from the broken step on the same machine, with the run already made", async () => {
    const chain = await start(["ROW=kl"]);
    const [first, second, third] = chain.stepRows;
    await db.job.updateMany({ where: { id: { in: [first!.id, second!.id] } }, data: { status: "DONE", host: workers.live } });
    await db.chain.update({ where: { id: chain.id }, data: { host: workers.live, run: RUN_PATH } });
    await db.job.update({ where: { id: third!.id }, data: { status: "FAILED", reason: "FAILED", params: ["ROW=kl", `RUN=${RUN_PATH}`] } });
    await settle(chain.id);
    assert.equal((await as("engineer").get(`/api/chains/${chain.id}`)).body.status, "FAILED");
    const again = await as("engineer").post(`/api/chains/${chain.id}/retry`);
    assert.equal(again.status, 201, again.text);
    made.push(again.body.id as string);
    assert.deepEqual([again.body.host, again.body.run, again.body.retryOfId], [workers.live, RUN_PATH, chain.id]);
    assert.deepEqual((again.body.stepRows as Step[]).map((one) => [one.goal, one.status, one.params]), [[goal("deploy"), "QUEUED", ["ROW=kl", `RUN=${RUN_PATH}`]]]);
    assert.equal((await as("engineer").post(`/api/chains/${again.body.id as string}/retry`)).body.message, "CHAIN_NOT_STOPPED");
  });

  it("asks the running step to stop and ends the steps not started", async () => {
    const chain = await start();
    await db.job.update({ where: { id: chain.stepRows[0]!.id }, data: { status: "RUNNING", host: workers.live, beatAt: new Date() } });
    await settle(chain.id);
    const cancelled = await as("engineer").post(`/api/chains/${chain.id}/cancel`);
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.body.status, "CANCELLING");
    assert.deepEqual((cancelled.body.stepRows as Step[]).map((one) => [one.status, one.reason]), [["CANCELLING", null], ["CANCELLED", "CANCELLED"], ["CANCELLED", "CANCELLED"]]);
    assert.equal((await as("engineer").post(`/api/chains/${chain.id}/cancel`)).body.message, "CHAIN_NOT_RUNNING");
  });

  it("fails the step of a worker that stopped beating and stops its chain", async () => {
    const chain = await start(["ROW=kl"]);
    await db.job.update({ where: { id: chain.stepRows[0]!.id }, data: { status: "RUNNING", beatAt: new Date(Date.now() - MS_PER_HOUR) } });
    assert.deepEqual((await steps(chain.id)).map((one) => [one.status, one.reason]), [["FAILED", "WORKER_LOST"], ["CANCELLED", "CHAIN_STOPPED"], ["CANCELLED", "CHAIN_STOPPED"]]);
    assert.equal((await as("engineer").get(`/api/chains/${chain.id}`)).body.status, "FAILED");
    const job = await as("engineer").get(`/api/jobs/${chain.stepRows[1]!.id}`);
    assert.deepEqual(job.body.chain, { id: chain.id, chain: chainName, step: 1, steps: 3 });
  });

  it("keeps chains to staff", async () => {
    assert.equal((await as("user").get("/api/chains")).status, 403);
    assert.equal((await as("user").post("/api/chains").send({ chain: chainName })).status, 403);
  });
});
