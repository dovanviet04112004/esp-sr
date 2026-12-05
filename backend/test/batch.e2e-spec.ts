import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Role } from "@prisma/client";
import request from "supertest";

import { configure } from "../src/bootstrap.js";
import { BATCH_MAX } from "../src/common/dto/batch.dto.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { AUDIT_ACTIONS } from "../src/modules/audit/audit-actions.js";
import { hashPassword } from "../src/modules/auth/password.js";

const PASSWORD = "mot-mat-khau-thu-dai";

type Who = "admin" | "engineer" | "spare";
type Skipped = { id: string; reason: string };

describe("many-row actions on every list (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  const run = randomUUID().slice(0, 8);
  const board = `sr-t52-${run}`;
  const users = {} as Record<Who, { id: string; token: string }>;
  const speakerIds: string[] = [];
  const setIds: string[] = [];

  const post = (who: Who, path: string, body: object) =>
    request(app.getHttpServer()).post(`/api${path}`).set("Authorization", `Bearer ${users[who].token}`).send(body);
  const get = (who: Who, path: string) => request(app.getHttpServer()).get(`/api${path}`).set("Authorization", `Bearer ${users[who].token}`);
  const reasons = (skipped: Skipped[]) => Object.fromEntries(skipped.map((one) => [one.id, one.reason]));

  before(async () => {
    void validateEnv();
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    const hash = await hashPassword(PASSWORD);
    const roles: [Who, Role][] = [["admin", "ADMIN"], ["engineer", "ENGINEER"], ["spare", "ENGINEER"]];
    for (const [who, role] of roles) {
      const email = `${who}-t52-${run}@test.local`;
      const user = await db.user.create({ data: { email, name: `${who} ${run}`, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      users[who] = { id: user.id, token: login.body.accessToken as string };
    }
    await db.device.create({ data: { deviceId: board, name: `Bếp nhà ${run}`, status: "ACTIVE", online: false, chip: "esp32s3", board: "C" } });
  });

  after(async () => {
    const ids = Object.values(users).map((one) => one.id);
    await db.phrase.deleteMany({ where: { text: { contains: run } } });
    await db.rule.deleteMany({ where: { createdById: { in: ids } } });
    await db.notification.deleteMany({ where: { userId: { in: ids } } });
    await db.boardWork.deleteMany({ where: { deviceId: board } });
    await db.device.deleteMany({ where: { deviceId: board } });
    await db.commandSet.deleteMany({ where: { id: { in: setIds } } });
    await db.consent.deleteMany({ where: { speakerId: { in: speakerIds } } });
    await db.speaker.deleteMany({ where: { id: { in: speakerIds } } });
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it("refuses a whole batch that is empty, too long, repeats an id or holds a non-id", async () => {
    const tooMany = Array.from({ length: BATCH_MAX + 1 }, () => randomUUID());
    const twice = randomUUID();
    for (const ids of [[], tooMany, [twice, twice], ["not-an-id"]]) {
      assert.equal((await post("engineer", "/phrases/delete-many", { ids })).status, 400);
    }
  });

  it("pastes phrases one per line, lists the ones lacking samples first, switches and deletes many", async () => {
    const one = `bật quạt ${run}`;
    const two = `tắt quạt ${run}`;
    const pasted = await post("engineer", "/phrases/many", { kind: "COMMAND", texts: [one, `  bật   quạt ${run} `, "", two] });
    assert.equal(pasted.status, 200);
    assert.deepEqual(pasted.body, { added: 2, kept: 0 });
    assert.deepEqual((await post("engineer", "/phrases/many", { kind: "COMMAND", texts: [one, two] })).body, { added: 0, kept: 2 });

    const listed = await get("engineer", `/phrases?search=${run}&sort=fewest`);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.total, 2);
    const ids = (listed.body.rows as { id: string }[]).map((row) => row.id);
    assert.equal((await get("engineer", "/phrases?sort=most")).status, 400);

    const missing = randomUUID();
    const off = await post("engineer", "/phrases/state-many", { ids: [...ids, missing], active: false });
    assert.equal(off.status, 200);
    assert.equal(off.body.done, 2);
    assert.deepEqual(reasons(off.body.skipped as Skipped[]), { [missing]: "PHRASE_NOT_FOUND" });
    assert.equal(await db.phrase.count({ where: { id: { in: ids }, active: false } }), 2);
    assert.equal(await db.auditLog.count({ where: { subjectId: { in: ids }, action: AUDIT_ACTIONS.PHRASE_UPDATE } }), 2);

    const gone = await post("engineer", "/phrases/delete-many", { ids });
    assert.deepEqual(gone.body, { done: 2, skipped: [] });
    assert.equal(await db.phrase.count({ where: { id: { in: ids } } }), 0);
  });

  it("revokes every consent of many speakers, and only an ADMIN erases many voices", async () => {
    const consent = { purposes: ["TRAINING" as const], scope: "BOARD_PAGE", signedOn: new Date() };
    const held = await db.speaker.create({ data: { code: `t52a_${run}`, name: `Người A ${run}`, consents: { create: [consent, consent] } } });
    const bare = await db.speaker.create({ data: { code: `t52b_${run}`, name: `Người B ${run}` } });
    speakerIds.push(held.id, bare.id);

    const revoked = await post("engineer", "/speakers/revoke-many", { ids: [held.id, bare.id] });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.done, 1);
    assert.deepEqual(reasons(revoked.body.skipped as Skipped[]), { [bare.id]: "CONSENT_NONE" });
    assert.equal(await db.consent.count({ where: { speakerId: held.id, revokedAt: null } }), 0);
    assert.equal(await db.auditLog.count({ where: { subjectId: held.id, action: AUDIT_ACTIONS.CONSENT_REVOKE } }), 2);

    assert.equal((await post("engineer", "/speakers/erase-many", { ids: [held.id] })).status, 403);
    const erased = await post("admin", "/speakers/erase-many", { ids: [held.id, bare.id] });
    assert.deepEqual(erased.body, { done: 2, skipped: [] });
    assert.equal(await db.speaker.count({ where: { id: { in: [held.id, bare.id] }, erasedAt: { not: null }, name: null } }), 2);
  });

  it("switches and deletes many rules, locks many accounts but never one's own", async () => {
    const order = { scope: "DEVICE", deviceId: board, trigger: "DEVICE_OFFLINE", params: { minutes: 10 }, cooldownMin: 60, action: "NOTIFY" };
    const ruleIds: string[] = [];
    for (const name of ["một", "hai"]) {
      const made = await post("engineer", "/rules", { name: `luật ${name} ${run}`, ...order });
      assert.equal(made.status, 200, made.text);
      ruleIds.push(made.body.id as string);
    }
    assert.deepEqual((await post("engineer", "/rules/state-many", { ids: ruleIds, active: false })).body, { done: 2, skipped: [] });
    assert.equal(await db.rule.count({ where: { id: { in: ruleIds }, active: false } }), 2);
    assert.deepEqual((await post("engineer", "/rules/delete-many", { ids: ruleIds })).body, { done: 2, skipped: [] });

    assert.equal((await post("engineer", "/users/state-many", { ids: [users.spare.id], active: false })).status, 403);
    const locked = await post("admin", "/users/state-many", { ids: [users.admin.id, users.spare.id], active: false });
    assert.equal(locked.body.done, 1);
    assert.deepEqual(reasons(locked.body.skipped as Skipped[]), { [users.admin.id]: "USER_SELF" });
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: users.spare.id } })).active, false);
    assert.equal((await get("spare", "/auth/me")).status, 401);
    assert.deepEqual((await post("admin", "/users/state-many", { ids: [users.spare.id], active: true })).body, { done: 1, skipped: [] });
  });

  it("reads and finishes many notifications of one's own only", async () => {
    const mine = await Promise.all(
      [0, 1].map(() => db.notification.create({ data: { userId: users.engineer.id, kind: "RULE", level: "TODO", detail: {} } })),
    );
    const theirs = await db.notification.create({ data: { userId: users.admin.id, kind: "RULE", level: "TODO", detail: {} } });
    const ids = [...mine.map((one) => one.id), theirs.id];

    const read = await post("engineer", "/notifications/read-many", { ids });
    assert.equal(read.body.done, 2);
    assert.deepEqual(reasons(read.body.skipped as Skipped[]), { [theirs.id]: "NOTIFICATION_NOT_FOUND" });
    const done = await post("engineer", "/notifications/done-many", { ids });
    assert.equal(done.body.done, 2);
    assert.equal(await db.notification.count({ where: { id: { in: ids }, doneAt: { not: null } } }), 2);
    assert.equal((await db.notification.findUniqueOrThrow({ where: { id: theirs.id } })).readAt, null);
  });

  it("deletes many command sets but keeps one a board uses", async () => {
    const free = await db.commandSet.create({ data: { name: `bộ rảnh ${run}` } });
    const used = await db.commandSet.create({ data: { name: `bộ dùng ${run}` } });
    setIds.push(free.id, used.id);
    await db.device.update({ where: { deviceId: board }, data: { commandSetId: used.id } });

    const gone = await post("engineer", "/command-sets/delete-many", { ids: [free.id, used.id] });
    assert.equal(gone.body.done, 1);
    assert.deepEqual(reasons(gone.body.skipped as Skipped[]), { [used.id]: "COMMAND_SET_IN_USE" });
    await db.device.update({ where: { deviceId: board }, data: { commandSetId: null } });
  });

  it("finds recording work by board name without marks and closes many", async () => {
    const work = await db.boardWork.create({ data: { deviceId: board, phraseIds: [], styles: ["NORMAL"], takes: 1 } });
    const found = await get("engineer", `/recording/work?search=${encodeURIComponent(`bep nha ${run}`)}`);
    assert.equal(found.status, 200);
    assert.deepEqual((found.body.rows as { id: string }[]).map((row) => row.id), [work.id]);

    const missing = randomUUID();
    const closed = await post("engineer", "/recording/work/close-many", { ids: [work.id, missing] });
    assert.equal(closed.body.done, 1);
    assert.deepEqual(reasons(closed.body.skipped as Skipped[]), { [missing]: "WORK_NOT_FOUND" });
    const again = await post("engineer", "/recording/work/close-many", { ids: [work.id] });
    assert.deepEqual(reasons(again.body.skipped as Skipped[]), { [work.id]: "WORK_CLOSED" });
  });

  it("cancels many jobs and training runs, skipping ids it does not hold", async () => {
    const missing = randomUUID();
    for (const path of ["/jobs/cancel-many", "/chains/cancel-many"]) {
      const answer = await post("engineer", path, { ids: [missing] });
      assert.equal(answer.status, 200);
      assert.equal(answer.body.done, 0);
      assert.match((answer.body.skipped as Skipped[])[0].reason, /_NOT_FOUND$/);
    }
  });
});
