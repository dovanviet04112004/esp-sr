import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure } from "../src/bootstrap.js";
import { MinioService } from "../src/common/storage/minio.service.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const MS_PER_HOUR = 3_600_000;

type Who = "engineer" | "user";

describe("jobs for the workers (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let minio: MinioService;
  const run = randomUUID().slice(0, 8);
  const users = {} as Record<Who, { id: string; token: string }>;
  const workers = { live: `t17-live-${run}`, gone: `t17-gone-${run}` };
  const goal = (name: string) => `${name}-${run}`;
  const jobIds: string[] = [];
  const logKeys: string[] = [];

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${users[who].token}`),
  });
  const queue = async (name: string, params: string[] = []) => {
    const res = await as("engineer").post("/api/jobs").send({ goal: name, params });
    if (res.status === 201) {
      jobIds.push(res.body.id as string);
    }
    return res;
  };

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    minio = app.get(MinioService);
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [["engineer", "ENGINEER"], ["user", "USER"]] as [Who, Role][]) {
      const email = `${who}-t17-${run}@test.local`;
      const phone = role === "USER" ? `05${String(Date.now()).slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name: who, role, passwordHash: hash } });
      const res = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: res.body.accessToken as string };
    }
    const row = (name: string, gpu: boolean) => ({ goal: name, group: "check", description: `Run ${name}`, gpu, params: ["RUN"] });
    await db.worker.create({
      data: { name: workers.live, gpu: false, commit: "abc", goals: [row(goal("quick"), false), row(goal("train"), true)], beatAt: new Date() },
    });
    await db.worker.create({
      data: { name: workers.gone, gpu: true, commit: "abc", goals: [row(goal("old"), true)], beatAt: new Date(Date.now() - MS_PER_HOUR) },
    });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    if (logKeys.length > 0) {
      await minio.remove("logs", logKeys);
    }
    await db.job.deleteMany({ where: { id: { in: jobIds } } });
    await db.worker.deleteMany({ where: { name: { in: Object.values(workers) } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: jobIds } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("offers only the goals of live workers and queues one with its catalogue's group and GPU need", async () => {
    const offered = ((await as("engineer").get("/api/jobs/goals")).body as { goal: string; workers: string[] }[]).filter((one) =>
      one.goal.endsWith(run),
    );
    assert.deepEqual(offered.map((one) => one.goal).sort(), [goal("quick"), goal("train")].sort());
    assert.deepEqual(offered[0]?.workers, [workers.live]);
    const gone = await queue(goal("old"));
    assert.equal(gone.status, 409);
    assert.equal(gone.body.message, "GOAL_UNAVAILABLE", "a goal only a silent worker had is refused");
    const res = await queue(goal("train"), ["RUN=20261204_x", "SET=train.epochs=5"]);
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.status, "QUEUED");
    assert.equal(res.body.gpu, true);
    assert.equal(res.body.group, "check");
    assert.equal(await db.auditLog.count({ where: { action: "job.create", subjectId: res.body.id as string } }), 1);
  });

  it("refuses parameters that are not NAME=value, and keeps jobs to staff", async () => {
    for (const params of [["run=x"], ["RUN"], ["RUN=a\nrm -rf /"]]) {
      assert.equal((await queue(goal("quick"), params)).status, 400, JSON.stringify(params));
    }
    assert.equal((await as("user").get("/api/jobs")).status, 403);
    assert.equal((await as("user").post("/api/jobs").send({ goal: goal("quick") })).status, 403);
  });

  it("cancels a queued job at once and asks a running one to stop", async () => {
    const queued = await queue(goal("quick"));
    const cancelled = await as("engineer").post(`/api/jobs/${queued.body.id as string}/cancel`);
    assert.equal(cancelled.body.status, "CANCELLED");
    assert.equal((await as("engineer").post(`/api/jobs/${queued.body.id as string}/cancel`)).body.message, "JOB_NOT_RUNNING");
    const running = await queue(goal("quick"));
    await db.job.update({ where: { id: running.body.id as string }, data: { status: "RUNNING", beatAt: new Date(), host: workers.live } });
    const asked = await as("engineer").post(`/api/jobs/${running.body.id as string}/cancel`);
    assert.equal(asked.body.status, "CANCELLING", "the worker sees it in its next beat");
  });

  it("fails a job whose worker stopped beating, so it does not show running for ever", async () => {
    const stuck = await queue(goal("quick"));
    await db.job.update({ where: { id: stuck.body.id as string }, data: { status: "RUNNING", beatAt: new Date(Date.now() - MS_PER_HOUR) } });
    const seen = await as("engineer").get(`/api/jobs/${stuck.body.id as string}`);
    assert.equal(seen.body.status, "FAILED");
    assert.equal(seen.body.reason, "WORKER_LOST");
  });

  it("runs an ended job again, from the run it saved when its machine was lost", async () => {
    const lost = await queue(goal("train"), ["SET=train.epochs=5"]);
    const id = lost.body.id as string;
    const early = await as("engineer").post(`/api/jobs/${id}/retry`);
    assert.deepEqual([early.status, early.body.message], [409, "JOB_NOT_ENDED"]);
    await db.job.update({ where: { id }, data: { status: "RUNNING", resumeFrom: "/runs/a", beatAt: new Date(Date.now() - MS_PER_HOUR) } });
    assert.equal((await as("engineer").get(`/api/jobs/${id}`)).body.reason, "WORKER_LOST");
    const again = await as("engineer").post(`/api/jobs/${id}/retry`);
    assert.equal(again.status, 201, again.text);
    jobIds.push(again.body.id as string);
    assert.deepEqual([again.body.goal, again.body.status, again.body.gpu, again.body.params], [goal("train"), "QUEUED", true, ["SET=train.epochs=5"]]);
    const held = await db.job.findUniqueOrThrow({ where: { id: again.body.id as string } });
    assert.equal(held.resumeFrom, "/runs/a");
    await db.job.update({ where: { id: held.id }, data: { status: "FAILED", reason: "FAILED", resumeFrom: null } });
    const fresh = await as("engineer").post(`/api/jobs/${held.id}/retry`);
    jobIds.push(fresh.body.id as string);
    assert.equal((await db.job.findUniqueOrThrow({ where: { id: fresh.body.id as string } })).resumeFrom, null, "one that failed by itself starts over");
    assert.equal((await as("user").post(`/api/jobs/${id}/retry`)).status, 403);
    assert.equal((await as("engineer").post(`/api/jobs/${randomUUID()}/retry`)).status, 404);
  });

  it("reads the log chunk by chunk from where the last read stopped", async () => {
    const job = await queue(goal("quick"));
    const id = job.body.id as string;
    for (const [chunk, text] of ["dòng một\n", "dòng hai\n"].entries()) {
      const key = `jobs/${id}/log-${String(chunk).padStart(6, "0")}.txt`;
      logKeys.push(key);
      await minio.put("logs", key, text);
    }
    await db.job.update({ where: { id }, data: { logChunks: 2 } });
    const first = await as("engineer").get(`/api/jobs/${id}/log`);
    assert.equal(first.status, 200, first.text);
    assert.deepEqual(first.body, { text: "dòng một\ndòng hai\n", next: 2, more: false });
    assert.deepEqual((await as("engineer").get(`/api/jobs/${id}/log?from=2`)).body, { text: "", next: 2, more: false });
  });

  it("serves the measures the worker kept, none as an empty list", async () => {
    const job = await queue(goal("quick"));
    const id = job.body.id as string;
    assert.deepEqual((await as("engineer").get(`/api/jobs/${id}/metrics`)).body, { rows: [] });
    const key = `jobs/${id}/metrics.json`;
    logKeys.push(key);
    await minio.put("logs", key, JSON.stringify([{ step: 500, loss: 0.5 }, { step: 1000, loss: 0.25 }]));
    assert.deepEqual((await as("engineer").get(`/api/jobs/${id}/metrics`)).body, { rows: [{ step: 500, loss: 0.5 }, { step: 1000, loss: 0.25 }] });
    assert.equal((await as("user").get(`/api/jobs/${id}/metrics`)).status, 403);
  });
});
