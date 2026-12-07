import { ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Prisma, type NoticeItem, type NoticeItemState, type NoticeKind, type NoticeLevel, type NoticeOutcome } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { AudienceService } from "./audience.service.js";
import { factsFit, kebab, NOTICE_KINDS } from "./notice-kinds.js";
import { NotificationsService, type Subject } from "./notifications.service.js";

export interface Closing {
  state: Exclude<NoticeItemState, "OPEN">;
  outcome?: NoticeOutcome | null;
  actorId?: string | null;
}

/** What work carries from its first moment. */
export interface Opening {
  part?: string;
  facts?: Record<string, unknown>;
  level?: NoticeLevel;
}

/** The key of the one open item a subject, or one part of it, has for a kind (KEHOACH 10.11). */
export function itemKey(kind: NoticeKind, subjectId: string, part?: string): string {
  return part ? `${kebab(kind)}:${subjectId}:${part}` : `${kebab(kind)}:${subjectId}`;
}

// What retire appends to a closed item's key: its close, in epoch milliseconds.
const CLOSED_STAMP = Prisma.sql`(extract(epoch FROM "closedAt") * 1000)::bigint`;

/** The shared side of a notice (KEHOACH 10.11): one item for a piece of work, a row per holder, closed once for all of them. */
@Injectable()
export class NoticeItemsService {
  private readonly log = new Logger(NoticeItemsService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly audience: AudienceService,
    private readonly notices: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  /** Open the work a condition or a business row casts and seat its group, answering whether this call opened it. Work
   *  closed under the key holds it: a condition closed by hand is not opened again until it has cleared.
   *  @ctx any | after the write it tells of; logs its own failures, which the sweep repairs */
  async open(kind: NoticeKind, subject: Subject, opening: Opening = {}): Promise<boolean> {
    const key = itemKey(kind, subject.id, opening.part);
    try {
      const facts = opening.facts ?? {};
      if (!NOTICE_KINDS[kind].item || !factsFit(kind, facts)) {
        throw new Error(`${kind} with facts ${JSON.stringify(facts)} is no work of the kinds table`);
      }
      const made = await this.db.noticeItem.createMany({
        data: [
          {
            key,
            kind,
            subjectType: subject.type,
            subjectId: subject.id,
            deviceId: subject.deviceId ?? null,
            level: opening.level ?? NOTICE_KINDS[kind].level,
            facts: facts as Prisma.InputJsonObject,
          },
        ],
        skipDuplicates: true,
      });
      const item = await this.db.noticeItem.findUnique({ where: { key } });
      if (item?.state === "OPEN") {
        await this.regroup(item);
      }
      return made.count === 1;
    } catch (fell) {
      this.log.error(`item ${key} did not open: ${String(fell)}`);
      return false;
    }
  }

  /** Close the work for everybody: one UPDATE claims it, and only that call marks the rows read.
   *  @ctx any | after the write it tells of; logs its own failures */
  async close(key: string, closing: Closing): Promise<boolean> {
    try {
      const moved = await this.db.noticeItem.updateMany({
        where: { key, state: "OPEN" },
        data: { state: closing.state, outcome: closing.outcome ?? null, actorId: closing.actorId ?? null, closedAt: new Date() },
      });
      if (moved.count !== 1) {
        return false;
      }
      await this.settle(key);
      return true;
    } catch (fell) {
      this.log.error(`item ${key} did not close: ${String(fell)}`);
      return false;
    }
  }

  /** A condition is over: its open work closes, CLEARED unless told otherwise, and closed work under the key, by hand
   *  included, moves aside so the condition's next spell opens fresh work (KEHOACH 10.11).
   *  @ctx any | logs its own failures */
  async clear(key: string, closing: Closing = { state: "CLEARED" }): Promise<boolean> {
    // The common answer, a healthy board with nothing held, costs one indexed read.
    if (!(await this.db.noticeItem.findUnique({ where: { key }, select: { id: true } }))) {
      return false;
    }
    const cleared = await this.close(key, closing);
    try {
      await this.retire(key);
    } catch (fell) {
      this.log.error(`item ${key} was not moved aside: ${String(fell)}`);
    }
    return cleared;
  }

  /** The facts of open work as its condition reads now, kept quietly: the group heard of it once. */
  async restate(key: string, facts: Record<string, unknown>): Promise<void> {
    const held = await this.db.noticeItem.findUnique({ where: { key }, select: { id: true, kind: true, state: true, facts: true } });
    if (!held || held.state !== "OPEN" || JSON.stringify(held.facts) === JSON.stringify(facts) || !factsFit(held.kind, facts)) {
      return;
    }
    await this.db.$transaction([
      this.db.noticeItem.update({ where: { id: held.id }, data: { facts: facts as Prisma.InputJsonObject } }),
      this.db.notification.updateMany({ where: { itemId: held.id }, data: { facts: facts as Prisma.InputJsonObject } }),
    ]);
  }

  /** Close by hand the work of these rows of the viewer's own: "Xong" on a kind that takes it; audited (KEHOACH 10.11).
   *  @ctx any | NOTICE_NOT_FOUND for a row not the viewer's or not work, NOTICE_ITEM_NOT_RESOLVABLE, NOTICE_ITEM_CLOSED */
  async resolve(viewer: Viewer, rowId: string): Promise<void> {
    const row = await this.db.notification.findFirst({ where: { id: rowId, userId: viewer.userId, leftAt: null }, include: { item: true } });
    if (!row?.item) {
      throw new NotFoundException("NOTICE_NOT_FOUND");
    }
    if (!NOTICE_KINDS[row.item.kind].resolvable) {
      throw new ConflictException("NOTICE_ITEM_NOT_RESOLVABLE");
    }
    if (!(await this.close(row.item.key, { state: "DONE", outcome: "RESOLVED", actorId: viewer.userId }))) {
      throw new ConflictException("NOTICE_ITEM_CLOSED");
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.NOTICE_RESOLVE,
      subject: AUDIT_SUBJECTS.NOTICE,
      subjectId: row.item.key,
      meta: { kind: row.item.kind, deviceId: row.item.deviceId },
    });
  }

  /** Seat whoever the work reaches now and mark whoever it left; newcomers hear of it as at its opening, push included.
   *  @ctx any | one audience read and two statements */
  async regroup(item: NoticeItem): Promise<void> {
    const people = await this.audience.of(item.kind, { deviceId: item.deviceId });
    const left = await this.db.$queryRaw<{ userId: string }[]>`
      UPDATE "Notification" SET "leftAt" = now()
       WHERE "itemId" = ${item.id} AND "leftAt" IS NULL AND NOT ("userId" = ANY(${people}::text[]))
      RETURNING "userId"`;
    const seated =
      people.length === 0
        ? []
        : await this.db.$queryRaw<{ id: string; userId: string; at: Date }[]>`
            INSERT INTO "Notification" ("id", "userId", "kind", "itemId", "subjectType", "subjectId", "deviceId", "dedupKey", "facts")
            SELECT gen_random_uuid()::text, u."id", i."kind", i."id", i."subjectType", i."subjectId", i."deviceId", i."key", i."facts"
              FROM "NoticeItem" i
             CROSS JOIN unnest(${people}::text[]) AS seat("userId")
              JOIN "User" u ON u."id" = seat."userId"
             WHERE i."id" = ${item.id} AND i."state" = 'OPEN'
               FOR KEY SHARE OF u
            ON CONFLICT ("userId", "dedupKey") DO UPDATE SET "leftAt" = NULL, "raisedAt" = now()
             WHERE "Notification"."leftAt" IS NOT NULL
            RETURNING "id", "userId", "raisedAt" AS "at"`;
    for (const one of left) {
      this.notices.tell(one.userId, { op: "item", key: item.key, id: item.id, state: item.state });
    }
    const told = seated.map((one) => ({ id: one.id, userId: one.userId, tag: item.id, renotify: false, at: one.at }));
    await this.notices.announce(item.kind, told, item.level);
  }

  /** Every open item of these kinds, and the board's when one is named, seated again by its kind's rule. */
  async regroupOpen(where: Prisma.NoticeItemWhereInput = {}): Promise<void> {
    const open = await this.db.noticeItem.findMany({ where: { ...where, state: "OPEN" } });
    for (const item of open) {
      await this.regroup(item);
    }
  }

  // Every row of a closed item reads as read from its close, and every holder's open screens hear it.
  private async settle(key: string): Promise<void> {
    const item = await this.db.noticeItem.findUnique({ where: { key }, select: { id: true, state: true, closedAt: true } });
    if (!item) {
      return;
    }
    await this.db.notification.updateMany({ where: { itemId: item.id, readAt: null }, data: { readAt: item.closedAt ?? new Date() } });
    const holders = await this.db.notification.findMany({ where: { itemId: item.id, leftAt: null }, select: { userId: true } });
    for (const one of holders) {
      this.notices.tell(one.userId, { op: "item", key, id: item.id, state: item.state });
    }
  }

  // Closed work under a key moves to <key>:<close in ms> with its rows, keeping who handled it.
  private async retire(key: string): Promise<void> {
    await this.db.$executeRaw`
      WITH old AS (
        UPDATE "NoticeItem" SET "key" = "key" || ':' || ${CLOSED_STAMP}
         WHERE "key" = ${key} AND "state" <> 'OPEN'
        RETURNING "id", "key"
      )
      UPDATE "Notification" n SET "dedupKey" = old."key" FROM old WHERE n."itemId" = old."id"`;
  }
}
