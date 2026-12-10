import assert from "node:assert/strict";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { NoticeKind, Role } from "@prisma/client";
import request from "supertest";
import webpush from "web-push";

import { configure } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { itemKey, NoticeItemsService } from "../src/modules/notifications/notice-items.service.js";
import { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { pushBody, type NoticeFanoutJob } from "../src/modules/notifications/push.service.js";
import { QUEUE_TOKEN, type Queues } from "../src/queue/queue.module.js";
import { JOB, QUEUE } from "../src/queue/queues.js";

const PASSWORD = "mot-mat-khau-thu-dai";
const VAPID = webpush.generateVAPIDKeys();
// Every endpoint of the suite is on a name that never resolves, so no push can reach a real service.
const PUSH_DOMAIN = "e2e.invalid";
const WAIT_MS = 8000;
const POLL_MS = 100;
const QUIET_MS = 2500;

type Who = "admin" | "engineer" | "owner" | "other";

interface Sent {
  endpoint: string;
  body: Record<string, unknown>;
  at: number;
}

/** A browser's own key pair and secret, as PushManager would hand them over. */
function browserKeys(): { p256dh: string; auth: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}

describe("pushes of notices to the devices people turn them on for (e2e)", () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  let notices: NotificationsService;
  let items: NoticeItemsService;
  let original: typeof webpush.sendNotification;
  const run = randomUUID().slice(0, 8);
  const mine = `sr-tp-m-${run}`;
  const theirs = `sr-tp-t-${run}`;
  const boardName = `Kho đẩy ${run}`;
  const users = {} as Record<Who, { id: string; token: string; email: string; name: string }>;
  const sent: Sent[] = [];
  const tried = new Map<string, number>();
  // Status codes an endpoint answers, one per send, before it takes pushes again.
  const refusing = new Map<string, number[]>();
  const endpointOf = (device: string) => `https://push.${PUSH_DOMAIN}/${device}-${run}`;

  const as = (who: Who) => ({
    get: (path: string) => request(app.getHttpServer()).get(`/api${path}`).set("Authorization", `Bearer ${users[who].token}`),
    post: (path: string) => request(app.getHttpServer()).post(`/api${path}`).set("Authorization", `Bearer ${users[who].token}`),
    patch: (path: string) => request(app.getHttpServer()).patch(`/api${path}`).set("Authorization", `Bearer ${users[who].token}`),
    delete: (path: string) => request(app.getHttpServer()).delete(`/api${path}`).set("Authorization", `Bearer ${users[who].token}`),
  });
  const subscribe = (who: Who, device: string, extra: Record<string, unknown> = {}) =>
    as(who)
      .post("/notifications/subscribe")
      .send({ endpoint: endpointOf(device), ...browserKeys(), userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", locale: "vi", ...extra });
  const sentTo = (device: string, from = 0) => sent.slice(from).filter((one) => one.endpoint === endpointOf(device));
  const waitFor = async (check: () => boolean | Promise<boolean>, what: string) => {
    const deadline = Date.now() + WAIT_MS;
    while (!(await check())) {
      assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
      await new Promise((done) => setTimeout(done, POLL_MS));
    }
  };
  const quiet = () => new Promise((done) => setTimeout(done, QUIET_MS));
  const rowOf = (who: Who, kind: NoticeKind) => db.notification.findFirstOrThrow({ where: { userId: users[who].id, kind }, orderBy: { raisedAt: "desc" } });
  const board = (deviceId: string) => ({ type: "DEVICE" as const, id: deviceId, deviceId });

  before(async () => {
    process.env.QUEUE_PREFIX = `tp${run}`;
    process.env.VAPID_PUBLIC_KEY = VAPID.publicKey;
    process.env.VAPID_PRIVATE_KEY = VAPID.privateKey;
    process.env.VAPID_SUBJECT = "mailto:e2e@esp-sr.invalid";
    process.env.PUSH_ENDPOINT_HOSTS = `.${PUSH_DOMAIN}`;
    process.env.NOTICE_PUSH_GATHER_SECONDS = "1";
    void validateEnv();
    original = webpush.sendNotification;
    // The real request is built, VAPID signature and encrypted body included, and handed to nobody.
    webpush.sendNotification = (async (subscription: webpush.PushSubscription, payload?: string | Buffer | null, options?: webpush.RequestOptions) => {
      const details: webpush.RequestDetails = webpush.generateRequestDetails(subscription, String(payload), options);
      assert.match(String(details.headers.Authorization), /^vapid t=/);
      tried.set(subscription.endpoint, (tried.get(subscription.endpoint) ?? 0) + 1);
      const refusal = refusing.get(subscription.endpoint)?.shift();
      if (refusal !== undefined) {
        throw Object.assign(new Error(`e2e push service answered ${refusal}`), { statusCode: refusal });
      }
      sent.push({ endpoint: subscription.endpoint, body: JSON.parse(String(payload)) as Record<string, unknown>, at: Date.now() });
      return { statusCode: 201, body: "", headers: {} };
    }) as typeof webpush.sendNotification;
    const { AppModule } = await import("../src/app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    db = app.get(PrismaService);
    notices = app.get(NotificationsService);
    items = app.get(NoticeItemsService);
    const hash = await hashPassword(PASSWORD);
    const roles: [Who, Role][] = [["admin", "ADMIN"], ["engineer", "ENGINEER"], ["owner", "USER"], ["other", "USER"]];
    for (const [who, role] of roles) {
      const email = `${who}-tp-${run}@test.local`;
      const name = `${who} ${run}`;
      const phone = role === "USER" ? `07${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(-8)}` : null;
      const user = await db.user.create({ data: { email, phone, name, role, passwordHash: hash } });
      const login = await request(app.getHttpServer()).post("/api/auth/login").send({ login: email, password: PASSWORD });
      assert.equal(login.status, 200, login.text);
      users[who] = { id: user.id, token: login.body.accessToken as string, email, name };
    }
    await db.device.createMany({
      data: [
        // Offline like the BOARD_OFFLINE it tests: a sweep of any process here closes that work for a board online.
        { deviceId: mine, name: boardName, status: "ACTIVE", online: false, chip: "esp32s3", board: "C", ownerId: users.owner.id },
        { deviceId: theirs, status: "ACTIVE", online: true, chip: "esp32s3", board: "C", ownerId: users.other.id },
      ],
    });
  });

  after(async () => {
    webpush.sendNotification = original;
    const people = Object.values(users).map((one) => one.id);
    await db.noticeItem.deleteMany({ where: { OR: [{ deviceId: { in: [mine, theirs] } }, { key: { contains: run } }] } });
    await db.notification.deleteMany({ where: { userId: { in: people } } });
    await db.deviceOwnership.deleteMany({ where: { deviceId: { in: [mine, theirs] } } });
    await db.device.deleteMany({ where: { deviceId: { in: [mine, theirs] } } });
    await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: people } }, { subjectId: { in: people } }] } });
    await db.user.deleteMany({ where: { id: { in: people } } });
    await app.close();
  });

  it("takes a browser's subscription only on a known push service, and lists it without its keys", async () => {
    const key = await as("owner").get("/notifications/push-key");
    assert.equal(key.status, 200);
    assert.equal(key.body.publicKey, VAPID.publicKey);

    const made = await subscribe("owner", "owner-phone");
    assert.equal(made.status, 201, made.text);
    assert.deepEqual(Object.keys(made.body).sort(), ["createdAt", "endpoint", "id", "lastSentAt", "locale", "userAgent"]);
    for (const refused of ["https://fcm.googleapis.com/fcm/send/e2e", `http://push.${PUSH_DOMAIN}/plain`, "https://169.254.169.254/latest", "not a url"]) {
      const res = await as("owner").post("/notifications/subscribe").send({ endpoint: refused, ...browserKeys(), locale: "vi" });
      assert.equal(res.status, 400, refused);
      assert.equal(res.body.message, "PUSH_ENDPOINT_REFUSED", refused);
    }
    assert.equal((await as("owner").post("/notifications/subscribe").send({ endpoint: endpointOf("owner-x"), ...browserKeys(), locale: "fr" })).status, 400);

    const again = await subscribe("owner", "owner-phone", { locale: "en" });
    assert.equal(again.status, 201);
    assert.equal(again.body.id, made.body.id, "the same endpoint made a second device");
    assert.equal(again.body.locale, "en");
    assert.equal((await subscribe("owner", "owner-laptop")).status, 201);
    const listed = (await as("owner").get("/notifications/subscriptions")).body as { endpoint: string }[];
    assert.deepEqual(listed.map((one) => one.endpoint).sort(), [endpointOf("owner-laptop"), endpointOf("owner-phone")]);
    for (const [who, device] of [["engineer", "engineer-phone"], ["admin", "admin-phone"], ["other", "other-phone"]] as const) {
      assert.equal((await subscribe(who, device)).status, 201);
    }
  });

  it("pushes a reference with no name and no number, tagged by its work", async () => {
    const from = sent.length;
    const since = new Date(Date.now() - 3_600_000).toISOString();
    assert.ok(await items.open("BOARD_OFFLINE", board(mine), { facts: { since } }));
    await waitFor(() => sentTo("owner-phone", from).length > 0, "the owner's push");
    const [pushed] = sentTo("owner-phone", from);
    const item = await db.noticeItem.findUniqueOrThrow({ where: { key: itemKey("BOARD_OFFLINE", mine) } });
    const row = await rowOf("owner", "BOARD_OFFLINE");
    assert.deepEqual(Object.keys(pushed.body).sort(), ["category", "count", "id", "kind", "locale", "renotify", "tag", "v"]);
    assert.deepEqual(pushBody.parse(pushed.body), { v: 1, id: row.id, kind: "BOARD_OFFLINE", category: "BOARDS", count: 1, locale: "en", tag: item.id, renotify: false });
    const told = JSON.stringify(pushed.body);
    for (const secret of [boardName, mine, users.owner.name, since]) {
      assert.ok(!told.includes(secret), `the lock screen could read ${secret}`);
    }
    assert.equal(sentTo("owner-laptop", from).length, 1, "the owner's second device got nothing");
    assert.equal(sentTo("other-phone", from).length, 0, "a USER heard of a board not theirs");
    assert.ok(!pushBody.safeParse({ ...pushed.body, name: boardName }).success, "the schema took a name");
    assert.ok(!pushBody.safeParse({ ...pushed.body, tag: itemKey("BOARD_OFFLINE", mine) }).success, "the schema took a key with a board code");

    const counted = sent.length;
    await notices.raise("SAMPLE_AGAIN", { type: "WORK", id: randomUUID(), deviceId: mine }, { count: 7 });
    await waitFor(() => sent.slice(counted).some((one) => one.endpoint === endpointOf("owner-phone") && one.body.kind === "SAMPLE_AGAIN"), "the recording news");
    const again = sent.slice(counted).find((one) => one.body.kind === "SAMPLE_AGAIN");
    assert.ok(again && !Object.values(again.body).includes(7), "a number of the facts reached the lock screen");
    const device = await db.pushSubscription.findUniqueOrThrow({ where: { endpoint: endpointOf("owner-phone") } });
    assert.ok(device.lastSentAt, "a push that went did not mark its device");
  });

  it("pushes nothing of a kind whose push is off, while the bell keeps it, and pushes it once turned back on", async () => {
    const off = await as("owner").post("/notifications/preferences").send({ kind: "BOARD_UPDATE", channel: "PUSH", on: false });
    assert.equal(off.status, 200, off.text);
    const from = sent.length;
    await notices.raise("BOARD_UPDATE", board(mine), { stage: "OFFERED", since: new Date().toISOString() });
    await quiet();
    assert.equal(sentTo("owner-phone", from).filter((one) => one.body.kind === "BOARD_UPDATE").length, 0, "a push the owner turned off went out");
    const kept = await rowOf("owner", "BOARD_UPDATE");
    assert.equal(kept.archivedAt, null, "turning push off silenced the bell");

    assert.equal((await as("owner").post("/notifications/preferences").send({ kind: "BOARD_UPDATE", channel: "PUSH", on: true })).status, 200);
    await notices.raise("BOARD_UPDATE", board(mine), { stage: "DONE", since: new Date().toISOString() });
    await waitFor(() => sentTo("owner-phone", from).some((one) => one.body.kind === "BOARD_UPDATE"), "the push turned back on");
    const back = sentTo("owner-phone", from).find((one) => one.body.kind === "BOARD_UPDATE");
    assert.deepEqual([back?.body.tag, back?.body.renotify], [kept.id, true], "news told again did not buzz under its own tag");

    assert.equal((await as("owner").post("/notifications/preferences").send({ kind: "SAMPLE_AGAIN", channel: "IN_APP", on: false })).status, 200);
    const muted = sent.length;
    await notices.raise("SAMPLE_AGAIN", { type: "WORK", id: randomUUID(), deviceId: mine }, { count: 2 });
    await quiet();
    assert.equal(sentTo("owner-phone", muted).length, 0, "news put away from the bell still pushed");
  });

  // Suites beside this one may raise rows for these staff accounts, so a window counts at least what this case opened.
  it("gathers what reaches ADMIN and ENGINEER into one push, and sends CRITICAL work at once", async () => {
    const from = sent.length;
    assert.ok(await items.open("BOARD_RAM_LOW", board(mine), { facts: { minKib: 2, floorKib: 4 } }));
    assert.ok(await items.open("BOARD_RAM_LOW", board(theirs), { facts: { minKib: 3, floorKib: 4 } }));
    const alert = `e2e-${run}`;
    assert.ok(await items.open("SYSTEM_ALERT", { type: "SYSTEM", id: alert }, { facts: { check: "SERVICE_DOWN", name: "redis" } }));
    const ram = (await db.noticeItem.findMany({ where: { kind: "BOARD_RAM_LOW", deviceId: { in: [mine, theirs] } } })).map((one) => one.id);
    const critical = await db.noticeItem.findUniqueOrThrow({ where: { key: itemKey("SYSTEM_ALERT", alert) } });
    await waitFor(() => sentTo("admin-phone", from).some((one) => one.body.tag === critical.id), "the CRITICAL push");
    await waitFor(() => sentTo("engineer-phone", from).some((one) => one.body.tag === "gathered"), "the engineer's gathered push");
    await quiet();
    const engineer = sentTo("engineer-phone", from);
    assert.ok(engineer.every((one) => !ram.includes(String(one.body.tag))), "each piece of work buzzed the engineer on its own");
    const gathered = engineer.find((one) => one.body.tag === "gathered");
    assert.ok(gathered && Number(gathered.body.count) >= 2);
    if (gathered.body.count === 2) {
      assert.equal(gathered.body.gathered, "work");
    }
    const admin = sentTo("admin-phone", from);
    assert.deepEqual(
      admin.filter((one) => one.body.tag === critical.id).map((one) => [one.body.kind, one.body.count]),
      [["SYSTEM_ALERT", 1]],
      "the CRITICAL work waited in the window",
    );
    assert.ok(admin.some((one) => one.body.tag === "gathered"), "the admin's other work was not gathered");
    assert.ok(admin.every((one) => one.body.tag !== "gathered" || one.body.kind !== "SYSTEM_ALERT"), "the window held CRITICAL work back");
    assert.equal(sentTo("owner-phone", from).length, 0, "RAM work reached a USER");
  });

  it("drops a device its push service calls gone, keeps one that refused the request, and tries a busy one again", async () => {
    assert.equal((await subscribe("owner", "owner-tablet")).status, 201);
    refusing.set(endpointOf("owner-tablet"), [410]);
    refusing.set(endpointOf("owner-laptop"), [400]);
    refusing.set(endpointOf("owner-phone"), [503]);
    const from = sent.length;
    const before = tried.get(endpointOf("owner-phone")) ?? 0;
    await notices.raise("BOARD_UPDATE", board(mine), { stage: "FAILED", since: new Date().toISOString() });
    await waitFor(async () => (await db.pushSubscription.count({ where: { endpoint: endpointOf("owner-tablet") } })) === 0, "the gone device dropped");
    await waitFor(() => (tried.get(endpointOf("owner-phone")) ?? 0) > before, "the busy device tried");
    assert.equal(await db.pushSubscription.count({ where: { endpoint: endpointOf("owner-laptop") } }), 1, "a device that refused one request was dropped");

    const queue = (app.get(QUEUE_TOKEN) as Queues)[QUEUE.notify];
    let retry: Awaited<ReturnType<typeof queue.getDelayed>>[number] | undefined;
    await waitFor(async () => {
      retry = (await queue.getDelayed()).find((job) => job.name === JOB.noticeFanout && (job.data as NoticeFanoutJob).rows.some((row) => row.userId === users.owner.id));
      return retry !== undefined;
    }, "the retry of the busy device");
    const owed = (retry?.data as NoticeFanoutJob).rows.flatMap((row) => row.devices ?? []);
    const phone = await db.pushSubscription.findUniqueOrThrow({ where: { endpoint: endpointOf("owner-phone") } });
    assert.deepEqual(owed, [phone.id], "the retry holds other than the busy device");
    await retry?.promote();
    await waitFor(() => sentTo("owner-phone", from).some((one) => one.body.kind === "BOARD_UPDATE"), "the retried push");
    assert.equal(sentTo("owner-laptop", from).length, 0, "a refused request was sent again");
  });

  it("signs a browser out with its push, leaving the account's other devices", async () => {
    const second = await request(app.getHttpServer()).post("/api/auth/login").send({ login: users.owner.email, password: PASSWORD });
    const out = await request(app.getHttpServer())
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${second.body.accessToken as string}`)
      .send({ pushEndpoint: endpointOf("owner-laptop") });
    assert.equal(out.status, 204, out.text);
    assert.equal(await db.pushSubscription.count({ where: { endpoint: endpointOf("owner-laptop") } }), 0, "the signed-out browser still takes push");
    assert.equal(await db.pushSubscription.count({ where: { endpoint: endpointOf("owner-phone") } }), 1, "signing one browser out silenced another");

    const stranger = await request(app.getHttpServer()).post("/api/auth/login").send({ login: users.other.email, password: PASSWORD });
    const named = await request(app.getHttpServer())
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${stranger.body.accessToken as string}`)
      .send({ pushEndpoint: endpointOf("owner-phone") });
    assert.equal(named.status, 204);
    assert.equal(await db.pushSubscription.count({ where: { endpoint: endpointOf("owner-phone") } }), 1, "a sign-out dropped somebody else's device");
    const bare = await request(app.getHttpServer()).post("/api/auth/login").send({ login: users.other.email, password: PASSWORD });
    assert.equal((await request(app.getHttpServer()).post("/api/auth/logout").set("Authorization", `Bearer ${bare.body.accessToken as string}`)).status, 204);
  });

  it("lets nobody remove or take over another account's device", async () => {
    const phone = await db.pushSubscription.findUniqueOrThrow({ where: { endpoint: endpointOf("owner-phone") } });
    const removed = await as("other").delete(`/notifications/subscriptions/${phone.id}`);
    assert.equal(removed.status, 404);
    assert.equal(removed.body.message, "PUSH_DEVICE_NOT_FOUND");
    assert.equal((await as("other").delete(`/notifications/subscribe?endpoint=${encodeURIComponent(phone.endpoint)}`)).status, 204);
    const bare = await as("other").delete("/notifications/subscribe");
    assert.deepEqual([bare.status, bare.body.message], [400, "PUSH_ENDPOINT_REQUIRED"]);
    const taken = await subscribe("other", "owner-phone");
    assert.deepEqual([taken.status, taken.body.message], [409, "PUSH_ENDPOINT_TAKEN"]);
    const still = await db.pushSubscription.findUniqueOrThrow({ where: { endpoint: endpointOf("owner-phone") } });
    assert.deepEqual([still.userId, still.p256dh], [users.owner.id, phone.p256dh], "another account changed the owner's device");
    assert.ok(!(((await as("other").get("/notifications/subscriptions")).body as { id: string }[]).some((one) => one.id === phone.id)));

    assert.equal((await as("owner").delete(`/notifications/subscriptions/${phone.id}`)).status, 204);
    assert.equal(await db.pushSubscription.count({ where: { id: phone.id } }), 0);
  });

  it("offers a push switch for every kind a role receives, work included, and keeps work in the bell", async () => {
    const offered = (await as("owner").get("/notifications/preferences")).body as { kind: NoticeKind; channel: string; mutable: boolean }[];
    const kinds = [...new Set(offered.map((one) => one.kind))];
    for (const kind of kinds) {
      assert.deepEqual(offered.filter((one) => one.kind === kind).map((one) => one.channel), ["IN_APP", "PUSH"], kind);
    }
    assert.ok(offered.filter((one) => one.channel === "PUSH").every((one) => one.mutable));
    assert.equal(offered.find((one) => one.kind === "SAMPLE_REQUEST" && one.channel === "IN_APP")?.mutable, false);
    assert.equal((await as("owner").post("/notifications/preferences").send({ kind: "SAMPLE_REQUEST", channel: "PUSH", on: false })).status, 200);
    const locked = await as("owner").post("/notifications/preferences").send({ kind: "SAMPLE_REQUEST", channel: "IN_APP", on: false });
    assert.deepEqual([locked.status, locked.body.message], [409, "NOTICE_CHANNEL_LOCKED"]);
    const foreign = await as("owner").post("/notifications/preferences").send({ kind: "SYSTEM_ALERT", channel: "PUSH", on: false });
    assert.deepEqual([foreign.status, foreign.body.message], [404, "NOTICE_NOT_FOUND"]);
  });

  it("drops every device of an account that is locked", async () => {
    assert.equal(await db.pushSubscription.count({ where: { userId: users.other.id } }), 1);
    const locked = await as("admin").patch(`/users/${users.other.id}`).send({ active: false });
    assert.equal(locked.status, 200, locked.text);
    assert.equal(await db.pushSubscription.count({ where: { userId: users.other.id } }), 0, "a locked account's phone still takes push");
    assert.equal(await db.pushSubscription.count({ where: { userId: users.engineer.id } }), 1, "a lock dropped another account's device");
  });
});
