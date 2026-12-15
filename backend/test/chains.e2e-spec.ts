import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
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
import { derivedName } from "../src/modules/jobs/chains.service.js";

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
  // Named so it stays out of the first test's filter on the run's suffix.
  const releasing = `release-${run}-chain`;
  const joining = `join-${run}-chain`;
  const word = `gọi máy ${run}`;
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
    const goals = ["features", "train", "deploy", "pack", "join"].map((name) => ({ goal: goal(name), group: "wake", description: name, gpu: name === "train", params: ["ROW"] }));
    const chain = {
      chain: chainName,
      group: "wake",
      description: "Wake to the .espdl of one row",
      model: chainName,
      params: ["SET", "ROW"],
      steps: [{ goal: goal("features") }, { goal: goal("train"), run: "makes" }, { goal: goal("deploy"), run: "takes", needs: ["ROW"], ladder: true, deploys: true }],
      chips: { default: "esp32s3", names: ["esp32s3", "esp32s31"] },
    };
    const models = { [chainName]: { run: "20261113_8ac386e_ffbc12", row: "kl", word: "vừng ơi" } };
    const data = { split: "wake/vung1", files: [{ file: "train_pos.txt", clips: 1676, hours: 0.6 }] };
    const fixedChain = { ...chain, chain: `fixed-${run}`, fixed: ["ROW=kl"], data };
    const releasingChain = {
      ...fixedChain,
      chain: releasing,
      steps: [{ goal: goal("features") }, { goal: goal("deploy"), deploys: true }, { goal: goal("pack"), release: true }],
    };
    const joiningChain = {
      ...chain,
      chain: joining,
      data: { ...data, base: "vung1", split_keys: ["simulate.split", "train.split"], word, rooms: { test: ["sr-t"], learning: ["sr-t"] } },
      steps: [{ goal: goal("join"), app: true }, { goal: goal("features") }, { goal: goal("train"), run: "makes" }],
    };
    await db.worker.create({
      data: { name: workers.live, gpu: true, commit: "abc", goals, chains: [chain, fixedChain, releasingChain, joiningChain], models, beatAt: new Date() },
    });
    await db.worker.create({
      data: { name: workers.gone, gpu: true, commit: "abc", goals, chains: [{ ...chain, chain: `old-${run}` }], beatAt: new Date(Date.now() - MS_PER_HOUR) },
    });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.chain.deleteMany({ where: { id: { in: made } } });
    await db.dataset.deleteMany({ where: { name: { startsWith: `j${run}` } } });
    await db.phrase.deleteMany({ where: { text: { endsWith: run }, kind: "WAKE" } });
    await db.worker.deleteMany({ where: { name: { in: Object.values(workers) } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { subjectId: { in: made } }] } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("offers a live worker's chains and queues each step, the deploy waiting for its row", async () => {
    const offered = (
      (await as("engineer").get("/api/chains/catalogue")).body as { chain: string; gpu: boolean; workers: string[]; deployed: unknown; fixed: string[]; data: unknown }[]
    ).filter((one) => one.chain.endsWith(run));
    assert.deepEqual(
      offered.map((one) => [one.chain, one.gpu, one.workers, one.fixed]),
      [
        [`fixed-${run}`, true, [workers.live], ["ROW=kl"]],
        [chainName, true, [workers.live], []],
      ],
    );
    assert.deepEqual(offered[0]?.deployed, { run: "20261113_8ac386e_ffbc12", row: "kl", word: "vừng ơi" }, "the card shows what the board runs");
    assert.deepEqual(
      offered.map((one) => one.data),
      [{ split: "wake/vung1", files: [{ file: "train_pos.txt", clips: 1676, hours: 0.6 }] }, null],
      "the card shows what the model learns from",
    );
    const fixed = await as("engineer").post("/api/chains").send({ chain: `fixed-${run}` });
    assert.equal(fixed.status, 201, fixed.text);
    made.push(fixed.body.id as string);
    assert.deepEqual(
      (fixed.body.stepRows as Step[]).map((one) => [one.status, one.params]),
      [["QUEUED", ["ROW=kl"]], ["QUEUED", ["ROW=kl"]], ["QUEUED", ["ROW=kl"]]],
      "a fixed chain asks nobody anything",
    );
    const other = await as("engineer").post("/api/chains").send({ chain: `fixed-${run}`, chip: "esp32s31" });
    assert.equal(other.status, 201, other.text);
    made.push(other.body.id as string);
    assert.deepEqual(
      (other.body.stepRows as Step[]).map((one) => [one.goal, one.params]),
      [
        [goal("features"), ["ROW=kl", "SRPIPE_CHIP=esp32s31"]],
        [goal("train"), ["ROW=kl", "SRPIPE_CHIP=esp32s31"]],
      ],
      "another chip never deploys into this repo's firmware",
    );
    assert.equal((await as("engineer").post("/api/chains").send({ chain: `fixed-${run}`, chip: "esp32p4" })).body.message, "CHIP_UNKNOWN");
    const gone = await as("engineer").post("/api/chains").send({ chain: `old-${run}` });
    assert.equal(gone.status, 409);
    assert.equal(gone.body.message, "CHAIN_UNAVAILABLE");
    assert.equal((await as("engineer").post("/api/chains").send({ chain: chainName, params: ["RUN=/x"] })).status, 400, "the run is the chain's own");
    const chain = await start(["SET=train.epochs=5"]);
    assert.equal(chain.status, "QUEUED");
    assert.deepEqual(chain.stepRows.map((one) => [one.status, one.needs]), [["QUEUED", []], ["QUEUED", []], ["WAITING", ["ROW"]]]);
    assert.equal(await db.auditLog.count({ where: { action: "chain.create", subjectId: chain.id } }), 1);
    const byId = (await as("engineer").get(`/api/chains?search=${chain.id.slice(0, 8)}`)).body as { rows: { id: string }[] };
    assert.deepEqual(byId.rows.map((one) => one.id), [chain.id], "the search's 'see all' link finds a run by its id");
    const rows = [{ row: "kl", choosable: true, figures: { threshold_permille: 790 } }];
    await db.chain.update({ where: { id: chain.id }, data: { ladder: rows } });
    const read = (await as("engineer").get(`/api/chains/${chain.id}`)).body as { ladder: unknown; stepRows: { makesLadder: boolean }[] };
    assert.deepEqual(read.ladder, rows, "the int8 rows a person picks from");
    assert.deepEqual(read.stepRows.map((one) => one.makesLadder), [false, false, true]);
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

  it("goes on with the run a stopped step saved, and leaves a step's own retry to its chain", async () => {
    const chain = await start(["ROW=kl"]);
    const [first, second] = chain.stepRows;
    await db.job.update({ where: { id: first!.id }, data: { status: "DONE", host: workers.live } });
    await db.job.update({ where: { id: second!.id }, data: { status: "CANCELLED", reason: "CANCELLED", resumeFrom: RUN_PATH } });
    await db.chain.update({ where: { id: chain.id }, data: { host: workers.live } });
    await settle(chain.id);
    assert.equal((await as("engineer").post(`/api/jobs/${second!.id}/retry`)).body.message, "JOB_OF_CHAIN");
    const again = await as("engineer").post(`/api/chains/${chain.id}/retry`);
    assert.equal(again.status, 201, again.text);
    made.push(again.body.id as string);
    const rows = await db.job.findMany({ where: { chainId: again.body.id as string }, orderBy: { step: "asc" } });
    assert.deepEqual(rows.map((one) => [one.goal, one.resumeFrom, one.params]), [[goal("train"), RUN_PATH, ["ROW=kl"]], [goal("deploy"), null, ["ROW=kl"]]]);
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

  it("marks the release step for the worker and drops it with the deploy for another chip", async () => {
    const offer = ((await as("engineer").get("/api/chains/catalogue")).body as { chain: string; steps: { release: boolean }[] }[]).find((one) => one.chain === releasing);
    assert.deepEqual(offer?.steps.map((one) => one.release), [false, false, true]);
    const own = await as("engineer").post("/api/chains").send({ chain: releasing });
    assert.equal(own.status, 201, own.text);
    made.push(own.body.id as string);
    assert.deepEqual(
      (own.body.stepRows as (Step & { makesRelease: boolean })[]).map((one) => [one.goal, one.makesRelease]),
      [
        [goal("features"), false],
        [goal("deploy"), false],
        [goal("pack"), true],
      ],
    );
    assert.deepEqual(own.body.releases, [], "nothing sent before the step ran");
    const other = await as("engineer").post("/api/chains").send({ chain: releasing, chip: "esp32s31" });
    assert.equal(other.status, 201, other.text);
    made.push(other.body.id as string);
    assert.deepEqual((other.body.stepRows as Step[]).map((one) => one.goal), [goal("features")], "it packs firmware/models/ of this repo's chip");
    const step = (own.body.stepRows as Step[])[1]!;
    await db.job.updateMany({ where: { chainId: own.body.id as string, step: { lt: 2 } }, data: { status: "DONE", host: workers.live } });
    await db.job.update({ where: { id: step.id }, data: { status: "FAILED", reason: "FAILED" } });
    await settle(own.body.id as string);
    const again = await as("engineer").post(`/api/chains/${own.body.id as string}/retry`);
    assert.equal(again.status, 201, again.text);
    made.push(again.body.id as string);
    assert.deepEqual((again.body.stepRows as (Step & { makesRelease: boolean })[]).map((one) => [one.goal, one.makesRelease]), [
      [goal("deploy"), false],
      [goal("pack"), true],
    ]);
  });

  it("lists and counts the runs of one model, its finished ones being its trained models", async () => {
    const listed = await as("engineer").get(`/api/chains?chain=${chainName}&take=200`);
    assert.equal(listed.status, 200, listed.text);
    const rows = listed.body.rows as { chain: string }[];
    assert.ok(rows.length > 0 && rows.every((one) => one.chain === chainName));
    const counts = await as("engineer").get("/api/chains/counts");
    assert.equal(counts.body.byChain[chainName], listed.body.total);
    assert.equal((await as("engineer").get("/api/chains?chain=Not_A_Chain")).status, 400);
  });

  it("joins the datasets flagged for its own wake word, unless none is or SET names the split", async () => {
    const begin = async (params: string[]) => {
      const res = await as("engineer").post("/api/chains").send({ chain: joining, params });
      assert.equal(res.status, 201, res.text);
      made.push(res.body.id as string);
      return res.body as { stepRows: Step[] };
    };
    assert.deepEqual((await begin([])).stepRows.map((one) => one.goal), [goal("features"), goal("train")], "nothing flagged: no join step");

    const [mine, other] = await Promise.all([word, `chào máy ${run}`].map((text) => db.phrase.create({ data: { text, kind: "WAKE" } })));
    const dataset = async (suffix: string, items: number, wakeId: string, withdrawn = false) => {
      const sha = createHash("sha256").update(suffix).digest("hex");
      const made = await db.dataset.create({
        data: {
          name: `j${run}${suffix}`,
          version: 1,
          rule: {},
          valShare: 0,
          testShare: 0,
          manifestKey: `j${run}${suffix}_v1/manifest.json`,
          manifestSha256: sha,
          manifestBytes: 1,
          roles: {},
          withdrawnAt: withdrawn ? new Date() : null,
          items: {
            create: Array.from({ length: items }, (_, k) => ({
              bucket: "samples",
              objectKey: `k${k}`,
              sha256: sha,
              bytes: 1,
              file: `spk_001/${k}.wav`,
              speaker: "spk_001",
              source: "BOARD" as const,
              role: "TRAIN" as const,
              textSource: "PHRASE" as const,
              text: word,
              words: [],
              durationMs: 1000,
              kind: "WAKE" as const,
              wakeId,
            })),
          },
          uses: { create: { target: "WAKE", wakeId } },
        },
      });
      return { folder: `${made.name}_v1`, sha256: sha };
    };
    const b = await dataset("b", 1, mine.id);
    const a = await dataset("a", 2, mine.id);
    await dataset("c", 4, mine.id, true);
    await dataset("d", 8, other.id);
    const offer = ((await as("engineer").get("/api/chains/catalogue")).body as { chain: string; joins: unknown }[]).find((one) => one.chain === joining);
    assert.deepEqual(
      offer?.joins,
      { datasets: 2, items: 3, roomSeen: true, testBoards: ["sr-t"] },
      "this word's datasets, the withdrawn one left out, and the base split's test board fed to learning too",
    );

    const joined = derivedName("vung1", [b, a]);
    assert.equal(derivedName("vung1", [{ folder: "b_v2", sha256: "2".repeat(64) }, { folder: "a_v1", sha256: "1".repeat(64) }]), "vung1+9c7e92", "as srpipe names it");
    const started = await begin(["SET=train.epochs=3"]);
    assert.deepEqual(started.stepRows.map((one) => one.goal), [goal("join"), goal("features"), goal("train")]);
    assert.deepEqual(started.stepRows[0].params.filter((one) => /^(APP|SPLIT_AS|SET)=/.test(one)).sort(), [
      `APP=${a.folder}:${a.sha256},${b.folder}:${b.sha256}`,
      `SET=train.epochs=3 simulate.split=${joined} train.split=${joined}`,
      `SPLIT_AS=${joined}`,
    ]);
    const own = await begin(["SET=train.split=vung0"]);
    assert.deepEqual(own.stepRows.map((one) => one.goal), [goal("features"), goal("train")], "an engineer's own split is not joined");
    assert.ok(!own.stepRows[0].params.some((one) => one.startsWith("APP=")));
  });

  it("keeps chains to staff", async () => {
    assert.equal((await as("user").get("/api/chains")).status, 403);
    assert.equal((await as("user").post("/api/chains").send({ chain: chainName })).status, 403);
  });
});
