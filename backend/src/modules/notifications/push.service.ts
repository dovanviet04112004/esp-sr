import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NoticeKind, Prisma, type NoticeLevel, type PushSubscription, type Role } from "@prisma/client";
import webpush from "web-push";
import { z } from "zod";

import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { QUEUE_TOKEN, type Queues } from "../../queue/queue.module.js";
import { JOB, QUEUE } from "../../queue/queues.js";
import { PUSH_LOCALES, type PushLocale, type SubscribeDto, type SubscriptionView } from "./dto/notification.dto.js";
import { NOTICE_CATEGORIES, NOTICE_KINDS } from "./notice-kinds.js";

const GATHERED_TAG = "gathered";

/** What a push carries to a lock screen: references and a count, never a name or a number of the facts (KEHOACH 10.11). */
export const pushBody = z
  .object({
    v: z.literal(1),
    id: z.uuid(),
    kind: z.enum(NoticeKind),
    category: z.enum(NOTICE_CATEGORIES),
    count: z.number().int().positive(),
    locale: z.enum(PUSH_LOCALES),
    tag: z.union([z.uuid(), z.literal(GATHERED_TAG)]),
    renotify: z.boolean(),
    gathered: z.enum(["work", "news", "mixed"]).optional(),
  })
  .strict();

export type PushBody = z.infer<typeof pushBody>;

type Gathered = NonNullable<PushBody["gathered"]>;

/** A row the bell just showed, as its push needs it: tagged by its work's id, or by its own id when it is news. */
export interface Announced {
  id: string;
  userId: string;
  tag: string;
  renotify: boolean;
  at: Date;
}

/** One push owed to one account; a retry names the devices still owed, a first try owes every device. */
export interface PushRow {
  id: string;
  userId: string;
  tag: string;
  renotify: boolean;
  count?: number;
  gathered?: Gathered;
  devices?: string[];
}

export interface NoticeFanoutJob {
  kind: NoticeKind;
  rows: PushRow[];
  tries?: number;
}

export interface NoticeGatherJob {
  userId: string;
  since: string;
}

const DEAD = new Set([404, 410]);
// Busy and down are the push service's own state; any other refusal is about the request and would only repeat.
const TOO_MANY = 429;
const SERVER_ERROR = 500;
const RETRIES = 3;
const RETRY_MS = 30_000;
const BATCH = 1000;
// A push service answers in tens to hundreds of ms; fifty at once keeps a fan-out of thousands to seconds.
const AT_ONCE = 50;
// The notify worker runs one job at a time, so a push service that never answers must not hold it.
const TIMEOUT_MS = 10_000;
const MS_PER_S = 1000;
// The gather reads after its window closed, so every push the window held back was written before the read.
const GATHER_SLACK_MS = 1000;
const GATHERING: readonly Role[] = ["ADMIN", "ENGINEER"];

function viewOf(device: PushSubscription): SubscriptionView {
  return {
    id: device.id,
    endpoint: device.endpoint,
    userAgent: device.userAgent,
    locale: localeOf(device.locale),
    createdAt: device.createdAt.toISOString(),
    lastSentAt: device.lastSentAt?.toISOString() ?? null,
  };
}

function localeOf(held: string): PushLocale {
  return PUSH_LOCALES.find((one) => one === held) ?? "vi";
}

/** Whether a gathered push stands for work waiting, news, or both, so its lock screen says which. */
function gatheredOf(rows: { itemId: string | null }[]): Gathered {
  const work = rows.filter((one) => one.itemId !== null).length;
  return work === rows.length ? "work" : work === 0 ? "news" : "mixed";
}

/** Web push (KEHOACH 10.11): each person's devices, and the pushes of what the bell shows them, sent through the notify
 *  queue, gathered for ADMIN and ENGINEER, never with a name or a number. A push that fails never undoes its notice. */
@Injectable()
export class PushService {
  private readonly log = new Logger(PushService.name);
  private readonly publicKey: string | null;
  private readonly hosts: string[];
  private readonly windowMs: number;

  constructor(
    private readonly db: PrismaService,
    @Inject(QUEUE_TOKEN) private readonly queues: Queues,
    config: ConfigService<Env, true>,
  ) {
    const publicKey = config.get("VAPID_PUBLIC_KEY", { infer: true });
    const privateKey = config.get("VAPID_PRIVATE_KEY", { infer: true });
    const subject = config.get("VAPID_SUBJECT", { infer: true });
    this.publicKey = publicKey && privateKey && subject ? publicKey : null;
    if (publicKey && privateKey && subject) {
      webpush.setVapidDetails(subject, publicKey, privateKey);
    } else {
      this.log.warn("no VAPID keys: push is off, the bell still works");
    }
    this.hosts = config.get("PUSH_ENDPOINT_HOSTS", { infer: true });
    this.windowMs = config.get("NOTICE_PUSH_GATHER_SECONDS", { infer: true }) * MS_PER_S;
  }

  /** The public key a browser subscribes with; null while push is off. */
  key(): string | null {
    return this.publicKey;
  }

  /** Keep this browser's subscription, or refresh its keys and language: only on a known push service, and an endpoint
   *  another account holds stays with it.
   *  @ctx any | PUSH_OFF, PUSH_ENDPOINT_REFUSED, PUSH_ENDPOINT_TAKEN */
  async subscribe(userId: string, body: SubscribeDto): Promise<SubscriptionView> {
    if (!this.publicKey) {
      throw new ConflictException("PUSH_OFF");
    }
    if (!this.knownService(body.endpoint)) {
      throw new BadRequestException("PUSH_ENDPOINT_REFUSED");
    }
    const data = { p256dh: body.p256dh, auth: body.auth, userAgent: body.userAgent ?? null, locale: body.locale };
    const refreshed = await this.db.pushSubscription.updateMany({ where: { endpoint: body.endpoint, userId }, data });
    if (refreshed.count === 0) {
      try {
        await this.db.pushSubscription.create({ data: { userId, endpoint: body.endpoint, ...data } });
      } catch (fell) {
        if (fell instanceof Prisma.PrismaClientKnownRequestError && fell.code === "P2002") {
          throw new ConflictException("PUSH_ENDPOINT_TAKEN");
        }
        throw fell;
      }
    }
    return viewOf(await this.db.pushSubscription.findUniqueOrThrow({ where: { endpoint: body.endpoint } }));
  }

  /** The devices an account takes push on, newest first, without their keys. */
  async subscriptions(userId: string): Promise<SubscriptionView[]> {
    const held = await this.db.pushSubscription.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    return held.map(viewOf);
  }

  /** Stop push to one of the caller's own devices; another account's answers as missing.
   *  @ctx any | PUSH_DEVICE_NOT_FOUND */
  async drop(userId: string, id: string): Promise<void> {
    const gone = await this.db.pushSubscription.deleteMany({ where: { id, userId } });
    if (gone.count === 0) {
      throw new NotFoundException("PUSH_DEVICE_NOT_FOUND");
    }
  }

  /** Stop push to the browser that names its endpoint, the caller's own only.
   *  @ctx any | PUSH_ENDPOINT_REQUIRED, since no endpoint must never read as every device */
  async unsubscribe(userId: string, endpoint: string | undefined): Promise<void> {
    if (!endpoint) {
      throw new BadRequestException("PUSH_ENDPOINT_REQUIRED");
    }
    await this.db.pushSubscription.deleteMany({ where: { endpoint, userId } });
  }

  /** Queue the pushes of rows the bell just showed, for the people who keep the kind's push on and hold a device.
   *  @ctx any | never throws: a push that is not queued is logged and its notice stands */
  async queue(kind: NoticeKind, level: NoticeLevel, rows: Announced[]): Promise<void> {
    if (!this.publicKey || rows.length === 0) {
      return;
    }
    try {
      const wanted = await this.wanting(kind, [...new Set(rows.map((one) => one.userId))]);
      const pushed = rows.filter((one) => wanted.has(one.userId));
      const gathering = this.windowMs > 0 && level !== "CRITICAL" ? await this.gatherers(pushed) : new Set<string>();
      const now = pushed.filter((one) => !gathering.has(one.userId));
      for (let at = 0; at < now.length; at += BATCH) {
        const batch = now.slice(at, at + BATCH).map(({ id, userId, tag, renotify }) => ({ id, userId, tag, renotify }));
        await this.queues[QUEUE.notify].add(JOB.noticeFanout, { kind, rows: batch } satisfies NoticeFanoutJob);
      }
      const since = new Map<string, Date>();
      for (const one of pushed.filter((row) => gathering.has(row.userId))) {
        const held = since.get(one.userId);
        since.set(one.userId, held && held < one.at ? held : one.at);
      }
      // A window lives as long as its gather's delay, so a row after it opens the next window instead of being lost.
      for (const [userId, at] of since) {
        await this.queues[QUEUE.notify].add(
          JOB.noticeGather,
          { userId, since: at.toISOString() } satisfies NoticeGatherJob,
          { deduplication: { id: `gather-${userId}`, ttl: this.windowMs }, delay: this.windowMs + GATHER_SLACK_MS },
        );
      }
    } catch (fell) {
      this.log.error(`pushes of ${kind} were not queued: ${String(fell)}`);
    }
  }

  /** Send a fan-out job's pushes, each row to every device of its account it still owes.
   *  @ctx job | notify queue; a dead device is dropped, one a push service put off is tried again later */
  async fanOut(job: NoticeFanoutJob): Promise<void> {
    if (!this.publicKey) {
      return;
    }
    const rows = job.tries ? await this.stillOwed(job.rows) : job.rows;
    await this.retryLater(job.kind, await this.sendRows(job.kind, rows), job.tries ?? 0);
  }

  /** One push for what waited in an account's window: that notice alone, or "N new" under one tag.
   *  @ctx job | notify queue; rows read, put away, left, CRITICAL or of a push turned off meanwhile count for nothing */
  async gather(job: NoticeGatherJob): Promise<void> {
    if (!this.publicKey) {
      return;
    }
    const fresh = await this.db.notification.findMany({
      where: {
        userId: job.userId,
        readAt: null,
        archivedAt: null,
        leftAt: null,
        raisedAt: { gte: new Date(job.since) },
        OR: [{ itemId: null }, { item: { is: { state: "OPEN", level: { not: "CRITICAL" } } } }],
      },
      orderBy: [{ raisedAt: "desc" }, { id: "desc" }],
      take: BATCH,
      select: { id: true, kind: true, itemId: true },
    });
    const quiet = await this.db.notificationPreference.findMany({
      where: { userId: job.userId, channel: "PUSH", on: false, kind: { in: [...new Set(fresh.map((one) => one.kind))] } },
      select: { kind: true },
    });
    const off = new Set(quiet.map((one) => one.kind));
    const held = fresh.filter((one) => !off.has(one.kind) && (one.itemId !== null || NOTICE_KINDS[one.kind].level !== "CRITICAL"));
    const newest = held[0];
    if (!newest) {
      return;
    }
    const row: PushRow =
      held.length === 1
        ? { id: newest.id, userId: job.userId, tag: newest.itemId ?? newest.id, renotify: true }
        : { id: newest.id, userId: job.userId, tag: GATHERED_TAG, renotify: true, count: held.length, gathered: gatheredOf(held) };
    await this.retryLater(newest.kind, await this.sendRows(newest.kind, [row]), 0);
  }

  private knownService(endpoint: string): boolean {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      return false;
    }
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && this.hosts.some((allowed) => (allowed.startsWith(".") ? host.endsWith(allowed) : host === allowed));
  }

  // The accounts of a list that keep the kind's push on and hold at least one device.
  private async wanting(kind: NoticeKind, userIds: string[]): Promise<Set<string>> {
    const [off, held] = await Promise.all([
      this.db.notificationPreference.findMany({ where: { userId: { in: userIds }, kind, channel: "PUSH", on: false }, select: { userId: true } }),
      this.db.pushSubscription.findMany({ where: { userId: { in: userIds } }, distinct: ["userId"], select: { userId: true } }),
    ]);
    const quiet = new Set(off.map((one) => one.userId));
    return new Set(held.map((one) => one.userId).filter((userId) => !quiet.has(userId)));
  }

  private async gatherers(rows: Announced[]): Promise<Set<string>> {
    const staff = await this.db.user.findMany({
      where: { id: { in: [...new Set(rows.map((one) => one.userId))] }, role: { in: [...GATHERING] } },
      select: { id: true },
    });
    return new Set(staff.map((one) => one.id));
  }

  // A retry skips rows read, put away or left since, and work that closed meanwhile.
  private async stillOwed(rows: PushRow[]): Promise<PushRow[]> {
    const live = await this.db.notification.findMany({
      where: { id: { in: rows.map((one) => one.id) }, readAt: null, archivedAt: null, leftAt: null, OR: [{ itemId: null }, { item: { is: { state: "OPEN" } } }] },
      select: { id: true },
    });
    const owed = new Set(live.map((one) => one.id));
    return rows.filter((one) => owed.has(one.id));
  }

  // Each row to the devices it still owes, fifty rows at a time; answers the rows a push service put off.
  private async sendRows(kind: NoticeKind, rows: PushRow[]): Promise<PushRow[]> {
    const devices = await this.devicesOf([...new Set(rows.map((one) => one.userId))]);
    const owed: PushRow[] = [];
    for (let at = 0; at < rows.length; at += AT_ONCE) {
      await Promise.all(
        rows.slice(at, at + AT_ONCE).map(async (row) => {
          const held = (devices.get(row.userId) ?? []).filter((one) => row.devices?.includes(one.id) ?? true);
          const left = await this.sendTo(kind, row, held);
          if (left.length > 0) {
            owed.push({ ...row, devices: left });
          }
        }),
      );
    }
    return owed;
  }

  // Only what a push service put off goes again, a bounded number of rounds, each further apart.
  private async retryLater(kind: NoticeKind, owed: PushRow[], tries: number): Promise<void> {
    if (owed.length === 0) {
      return;
    }
    if (tries >= RETRIES) {
      this.log.warn(`${owed.length} ${kind} push(es) given up after ${tries} retries`);
      return;
    }
    for (let at = 0; at < owed.length; at += BATCH) {
      await this.queues[QUEUE.notify].add(
        JOB.noticeFanout,
        { kind, rows: owed.slice(at, at + BATCH), tries: tries + 1 } satisfies NoticeFanoutJob,
        { delay: RETRY_MS * 2 ** tries },
      );
    }
  }

  private async devicesOf(userIds: string[]): Promise<Map<string, PushSubscription[]>> {
    const held = await this.db.pushSubscription.findMany({ where: { userId: { in: userIds } } });
    const devices = new Map<string, PushSubscription[]>();
    for (const one of held) {
      devices.set(one.userId, [...(devices.get(one.userId) ?? []), one]);
    }
    return devices;
  }

  // Answers the devices a push service put off: busy, down or out of reach. One it calls gone is dropped (KEHOACH 10.11).
  private async sendTo(kind: NoticeKind, row: PushRow, devices: PushSubscription[]): Promise<string[]> {
    const owed: string[] = [];
    for (const device of devices) {
      const body = pushBody.safeParse({
        v: 1,
        id: row.id,
        kind,
        category: NOTICE_KINDS[kind].category,
        count: row.count ?? 1,
        locale: localeOf(device.locale),
        tag: row.tag,
        renotify: row.renotify,
        ...(row.gathered ? { gathered: row.gathered } : {}),
      });
      if (!body.success) {
        this.log.error(`a ${kind} push to ${device.userId} broke its schema: ${body.error.message}`);
        continue;
      }
      try {
        await webpush.sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, JSON.stringify(body.data), {
          timeout: TIMEOUT_MS,
        });
      } catch (fell) {
        const code = (fell as { statusCode?: number }).statusCode;
        if (code !== undefined && DEAD.has(code)) {
          await this.db.pushSubscription.deleteMany({ where: { id: device.id } });
          this.log.log(`dropped a device of ${device.userId} its push service called gone`);
        } else if (code === undefined || code === TOO_MANY || code >= SERVER_ERROR) {
          owed.push(device.id);
          this.log.warn(`push to a device of ${device.userId} put off: ${String(fell)}`);
        } else {
          this.log.warn(`push to a device of ${device.userId} refused: ${String(fell)}`);
        }
        continue;
      }
      await this.db.pushSubscription.updateMany({ where: { id: device.id }, data: { lastSentAt: new Date() } });
    }
    return owed;
  }
}
