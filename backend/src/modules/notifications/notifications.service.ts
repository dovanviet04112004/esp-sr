import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import {
  Prisma,
  type NoticeChannel,
  type NoticeItemState,
  type NoticeKind,
  type NoticeLevel,
  type NoticeSubject,
  type Notification,
} from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo, nextCursor, resumeAfter } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AudienceService } from "./audience.service.js";
import type { MarkAction, NoticeCountsView, NoticeFilter, NoticeRowView, NoticeStatus, NoticeSubjectView, PreferenceView } from "./dto/notification.dto.js";
import { factsFit, kebab, mutable, NOTICE_CHANNELS, NOTICE_KINDS, receives, type NoticeCategory } from "./notice-kinds.js";
import { PushService, type Announced } from "./push.service.js";

/** The bus event a person's own notice news travels on; realtime sends it to that person's sockets only. */
export const USER_FEED = "feed.user";

export type NoticeNews =
  | { op: "new"; id: string; kind: NoticeKind }
  | { op: "item"; key: string; id: string; state: NoticeItemState }
  | { op: "read" };

export interface UserFeed {
  userId: string;
  feed: "notice";
  body: NoticeNews;
}

/** What a notice is about: its kind of subject, the subject's id, and the board it concerns when there is one. */
export interface Subject {
  type: NoticeSubject;
  id: string;
  deviceId?: string | null;
}

/** One of three ways to name rows: their ids, every row of a filter, or every row about one board. */
export interface MarkSelection extends NoticeFilter {
  ids?: string[];
  all?: boolean;
  deviceId?: string;
}

const IN_APP: NoticeChannel = "IN_APP";

// A left row still lists, to read as moved; it counts nowhere. A put-away row leaves every tab but its own (KEHOACH 10.11).
const STATUS_WHERE: Record<NoticeStatus, Prisma.NotificationWhereInput> = {
  unread: { readAt: null, archivedAt: null, leftAt: null },
  action: { leftAt: null, archivedAt: null, item: { is: { state: "OPEN" } } },
  all: { archivedAt: null },
  archived: { archivedAt: { not: null } },
};

const MARKS: Record<MarkAction, { only: Prisma.NotificationWhereInput; data: (now: Date) => Prisma.NotificationUpdateManyMutationInput }> = {
  read: { only: { readAt: null }, data: (now) => ({ readAt: now }) },
  unread: { only: { readAt: { not: null } }, data: () => ({ readAt: null }) },
  archive: { only: { archivedAt: null }, data: (now) => ({ archivedAt: now }) },
  unarchive: { only: { archivedAt: { not: null } }, data: () => ({ archivedAt: null }) },
};

const ITEM_HELD = {
  item: { select: { key: true, kind: true, level: true, state: true, outcome: true, openedAt: true, closedAt: true, actor: { select: { id: true, name: true } } } },
} as const;

type Held = Prisma.NotificationGetPayload<{ include: typeof ITEM_HELD }>;

function kindsOf(category: NoticeCategory): NoticeKind[] {
  return (Object.keys(NOTICE_KINDS) as NoticeKind[]).filter((kind) => NOTICE_KINDS[kind].category === category);
}

/** The key a notice row of news is told under: one row per person for the same news about the same subject. */
export function newsKey(kind: NoticeKind, subject: Subject, part?: string): string {
  const base = `${kebab(kind)}:${kebab(subject.type)}:${subject.id}`;
  return part ? `${base}:${part}` : base;
}

/** The notification centre's people side (KEHOACH 10.11): news written for the right accounts, and each person's own rows
 *  read, counted and marked. A failure here never undoes what the notice tells of. */
@Injectable()
export class NotificationsService {
  private readonly log = new Logger(NotificationsService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly audience: AudienceService,
    private readonly bus: EventEmitter2,
    private readonly push: PushService,
  ) {}

  /** Tell news to the accounts its kind reaches now; told again with other facts it comes back as unread, with the same
   *  facts nothing changes. A person who turned the kind off still gets the row, put away.
   *  @ctx any | after the write it tells of; logs its own failures */
  async raise(kind: NoticeKind, subject: Subject, facts: Record<string, unknown>, opts: { part?: string; creatorId?: string | null; to?: string[] } = {}): Promise<number> {
    try {
      if (NOTICE_KINDS[kind].item) {
        throw new Error(`${kind} is work a group shares; NoticeItemsService opens it`);
      }
      if (!factsFit(kind, facts)) {
        throw new Error(`facts ${JSON.stringify(facts)} do not fit ${kind}`);
      }
      const people = opts.to ?? (await this.audience.of(kind, { deviceId: subject.deviceId, creatorId: opts.creatorId }));
      if (people.length === 0) {
        return 0;
      }
      const muted = await this.mutedOf(kind, people);
      const landed = await this.db.$queryRaw<{ id: string; userId: string; shown: boolean; renotify: boolean; at: Date }[]>`
        INSERT INTO "Notification" ("id", "userId", "kind", "subjectType", "subjectId", "deviceId", "dedupKey", "facts", "archivedAt")
        SELECT gen_random_uuid()::text, u."id", ${kind}::"NoticeKind", ${subject.type}::"NoticeSubject", ${subject.id},
               ${subject.deviceId ?? null}, ${newsKey(kind, subject, opts.part)}, ${JSON.stringify(facts)}::jsonb,
               CASE WHEN u."id" = ANY(${muted}::text[]) THEN now() END
          FROM "User" u
         WHERE u."id" = ANY(${people}::text[])
           FOR KEY SHARE OF u
        ON CONFLICT ("userId", "dedupKey") DO UPDATE
           SET "facts" = EXCLUDED."facts", "readAt" = NULL, "raisedAt" = now(), "remindCount" = "Notification"."remindCount" + 1,
               "archivedAt" = CASE WHEN EXCLUDED."archivedAt" IS NULL THEN NULL ELSE COALESCE("Notification"."archivedAt", EXCLUDED."archivedAt") END
         WHERE "Notification"."facts" IS DISTINCT FROM EXCLUDED."facts"
        RETURNING "id", "userId", ("archivedAt" IS NULL) AS "shown", ("remindCount" > 0) AS "renotify", "raisedAt" AS "at"`;
      const shown = landed.filter((row) => row.shown);
      await this.announce(kind, shown.map((row) => ({ id: row.id, userId: row.userId, tag: row.id, renotify: row.renotify, at: row.at })));
      return landed.length;
    } catch (fell) {
      this.log.error(`notice ${kind} about ${subject.type} ${subject.id} was not raised: ${String(fell)}`);
      return 0;
    }
  }

  /** Put away the open news of a kind about a board: what it asked for is past. Work has its own end (NoticeItemsService).
   *  @ctx any | after the write that ends it; logs its own failures */
  async retire(kind: NoticeKind, deviceId: string): Promise<void> {
    try {
      const gone = await this.db.$queryRaw<{ userId: string }[]>`
        UPDATE "Notification" SET "archivedAt" = now(), "readAt" = COALESCE("readAt", now())
         WHERE "kind" = ${kind}::"NoticeKind" AND "deviceId" = ${deviceId} AND "itemId" IS NULL AND "archivedAt" IS NULL
        RETURNING "userId"`;
      for (const userId of new Set(gone.map((one) => one.userId))) {
        this.tell(userId, { op: "read" });
      }
    } catch (fell) {
      this.log.error(`notices ${kind} about ${deviceId} were not put away: ${String(fell)}`);
    }
  }

  /** Send one account's sockets a reference to news of its own. */
  tell(userId: string, body: NoticeNews): void {
    this.bus.emit(USER_FEED, { userId, feed: "notice", body } satisfies UserFeed);
  }

  /** Tell each account's open screens of a row its bell just shows, then queue the row's push where the person keeps it on.
   *  @ctx any | the push leaves through the notify queue, never inside the caller, and its failure is only logged
   *  @param level the work's own when the row is work; news reads as its kind's */
  async announce(kind: NoticeKind, rows: Announced[], level: NoticeLevel = NOTICE_KINDS[kind].level): Promise<void> {
    for (const one of rows) {
      this.tell(one.userId, { op: "new", id: one.id, kind });
    }
    await this.push.queue(kind, level, rows);
  }

  /** The viewer's own rows under a filter, newest raised first, each with its work and its subject as the viewer may see it.
   *  @ctx any | resumes after a cursor; counts up to the ceiling */
  async list(viewer: Viewer, query: NoticeFilter & { cursor?: string; take: number }): Promise<Page<NoticeRowView>> {
    const where = await this.filterWhere(viewer, query);
    const resumed = query.cursor ? { AND: [where, resumeAfter("raisedAt", "desc", query.cursor) as Prisma.NotificationWhereInput] } : where;
    const [rows, found] = await Promise.all([
      this.db.notification.findMany({ where: resumed, orderBy: [{ raisedAt: "desc" }, { id: "desc" }], take: query.take + 1, include: ITEM_HELD }),
      this.db.notification.count({ where, take: COUNT_CEILING + 1 }),
    ]);
    return { rows: await this.shape(viewer, rows.slice(0, query.take)), ...countedTo(found), next: nextCursor(rows, query.take, (row) => row.raisedAt) };
  }

  /** One of the viewer's own rows; anybody else's answers as missing. */
  async one(viewer: Viewer, id: string): Promise<NoticeRowView> {
    const row = await this.db.notification.findFirst({ where: { id, userId: viewer.userId }, include: ITEM_HELD });
    if (!row) {
      throw new NotFoundException("NOTICE_NOT_FOUND");
    }
    const [view] = await this.shape(viewer, [row]);
    return view;
  }

  /** The bell's three numbers: unread rows, open work held, open critical work held (KEHOACH 10.11). */
  async counts(userId: string): Promise<NoticeCountsView> {
    const [unread, action, critical] = await Promise.all([
      this.db.notification.count({ where: { userId, ...STATUS_WHERE.unread } }),
      this.db.notification.count({ where: { userId, ...STATUS_WHERE.action } }),
      this.db.notification.count({ where: { userId, ...STATUS_WHERE.action, item: { is: { state: "OPEN", level: "CRITICAL" } } } }),
    ]);
    return { unread, action, critical };
  }

  /** Read, unread, put away or bring back the viewer's own rows, named exactly one way.
   *  @ctx any | one UPDATE; rows of other accounts are never touched */
  async mark(viewer: Viewer, action: MarkAction, chosen: MarkSelection): Promise<NoticeCountsView & { changed: number }> {
    const forms = [chosen.ids !== undefined, chosen.all === true, chosen.deviceId !== undefined].filter(Boolean).length;
    if (forms !== 1) {
      throw new BadRequestException("SELECTION_INVALID");
    }
    const which: Prisma.NotificationWhereInput = chosen.ids
      ? { userId: viewer.userId, id: { in: chosen.ids } }
      : chosen.deviceId
        ? { userId: viewer.userId, deviceId: chosen.deviceId }
        : await this.filterWhere(viewer, chosen);
    const changed = await this.db.notification.updateMany({ where: { AND: [which, MARKS[action].only] }, data: MARKS[action].data(new Date()) });
    if (changed.count > 0) {
      this.tell(viewer.userId, { op: "read" });
    }
    return { changed: changed.count, ...(await this.counts(viewer.userId)) };
  }

  /** Only the kinds this account's role can receive, one switch per channel, each saying whether it may turn (KEHOACH 10.11). */
  async preferences(viewer: Viewer): Promise<PreferenceView[]> {
    const held = await this.db.notificationPreference.findMany({ where: { userId: viewer.userId } });
    const known = new Map(held.map((row) => [`${row.kind}:${row.channel}`, row.on]));
    return (Object.keys(NOTICE_KINDS) as NoticeKind[])
      .filter((kind) => receives(kind, viewer.role))
      .flatMap((kind) =>
        NOTICE_CHANNELS.map((channel) => {
          const turns = mutable(kind, channel);
          return { kind, category: NOTICE_KINDS[kind].category, channel, on: turns ? (known.get(`${kind}:${channel}`) ?? true) : true, mutable: turns };
        }),
      );
  }

  /** Turn one kind on or off on one channel for oneself; a kind the role never receives answers as missing, work stays in the bell. */
  async setPreference(viewer: Viewer, body: { kind: NoticeKind; channel: NoticeChannel; on: boolean }): Promise<PreferenceView[]> {
    if (!receives(body.kind, viewer.role)) {
      throw new NotFoundException("NOTICE_NOT_FOUND");
    }
    if (!mutable(body.kind, body.channel)) {
      throw new ConflictException("NOTICE_CHANNEL_LOCKED");
    }
    await this.db.notificationPreference.upsert({
      where: { userId_kind_channel: { userId: viewer.userId, kind: body.kind, channel: body.channel } },
      update: { on: body.on },
      create: { userId: viewer.userId, kind: body.kind, channel: body.channel, on: body.on },
    });
    return this.preferences(viewer);
  }

  /** The people of a list who turned this kind off in the web; their rows land put away. */
  async mutedOf(kind: NoticeKind, userIds: string[]): Promise<string[]> {
    if (!mutable(kind, IN_APP) || userIds.length === 0) {
      return [];
    }
    const off = await this.db.notificationPreference.findMany({ where: { userId: { in: userIds }, kind, channel: IN_APP, on: false }, select: { userId: true } });
    return off.map((one) => one.userId);
  }

  private async filterWhere(viewer: Viewer, filter: NoticeFilter): Promise<Prisma.NotificationWhereInput> {
    const parts: Prisma.NotificationWhereInput[] = [{ userId: viewer.userId }, STATUS_WHERE[filter.status ?? "all"]];
    if (filter.category) {
      parts.push({ kind: { in: kindsOf(filter.category) } });
    }
    const term = filter.search?.trim();
    if (term) {
      const boards = await this.db.$queryRaw<{ deviceId: string }[]>`
        SELECT d."deviceId" FROM "Device" d
         WHERE ${codeHas(Prisma.sql`d."deviceId"`, term)} OR ${foldedHas(Prisma.sql`coalesce(d."name", '')`, term)}`;
      parts.push({ deviceId: { in: boards.map((one) => one.deviceId) } });
    }
    return { AND: parts };
  }

  // Names are read now, through the viewer's reach now: a board a USER no longer owns names nothing and opens nothing.
  private async shape(viewer: Viewer, rows: Held[]): Promise<NoticeRowView[]> {
    const subjects = await this.subjects(viewer, rows);
    return rows.map((row, at) => {
      const rule = NOTICE_KINDS[row.kind];
      const item = row.item;
      return {
        id: row.id,
        kind: row.kind,
        category: rule.category,
        level: item?.level ?? rule.level,
        facts: (row.facts ?? {}) as Record<string, unknown>,
        readAt: row.readAt?.toISOString() ?? null,
        archivedAt: row.archivedAt?.toISOString() ?? null,
        leftAt: row.leftAt?.toISOString() ?? null,
        raisedAt: row.raisedAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
        remindCount: row.remindCount,
        item: item
          ? {
              key: item.key,
              state: item.state,
              outcome: item.outcome,
              actor: item.actor,
              openedAt: item.openedAt.toISOString(),
              closedAt: item.closedAt?.toISOString() ?? null,
              resolvable: rule.resolvable === true && item.state === "OPEN" && row.leftAt === null,
            }
          : null,
        subject: subjects[at] ?? null,
      };
    });
  }

  private async subjects(viewer: Viewer, rows: Notification[]): Promise<(NoticeSubjectView | null)[]> {
    const staff = viewer.role !== "USER";
    const idsOf = (type: NoticeSubject) => [...new Set(rows.filter((row) => row.subjectType === type && row.subjectId).map((row) => row.subjectId as string))];
    const deviceIds = [...new Set(rows.flatMap((row) => (row.deviceId ? [row.deviceId] : [])))];
    const [devices, jobs, chains, people] = await Promise.all([
      deviceIds.length
        ? this.db.device.findMany({ where: { deviceId: { in: deviceIds } }, select: { deviceId: true, name: true, status: true, ownerId: true, owner: { select: { name: true } } } })
        : [],
      staff && idsOf("JOB").length ? this.db.job.findMany({ where: { id: { in: idsOf("JOB") } }, select: { id: true, goal: true } }) : [],
      staff && idsOf("CHAIN").length ? this.db.chain.findMany({ where: { id: { in: idsOf("CHAIN") } }, select: { id: true, chain: true } }) : [],
      viewer.role === "ADMIN" && idsOf("USER").length
        ? this.db.user.findMany({ where: { id: { in: idsOf("USER") } }, select: { id: true, name: true, email: true, phone: true } })
        : [],
    ]);
    const boards = new Map(devices.map((one) => [one.deviceId, one]));
    const jobNames = new Map(jobs.map((one) => [one.id, one.goal]));
    const chainNames = new Map(chains.map((one) => [one.id, one.chain]));
    const accounts = new Map(people.map((one) => [one.id, one]));
    return rows.map((row) => {
      if (!row.subjectType) {
        return null;
      }
      const board = row.deviceId ? boards.get(row.deviceId) : undefined;
      const seen = board !== undefined && (staff || (board.status === "ACTIVE" && board.ownerId === viewer.userId));
      const hidden: NoticeSubjectView = { type: row.subjectType, id: null, hidden: true, name: null, deviceId: null, ownerName: null, login: null };
      if (row.deviceId) {
        if (!seen || !board) {
          return hidden;
        }
        return {
          type: row.subjectType,
          id: row.subjectId,
          hidden: false,
          name: board.name ?? board.deviceId,
          deviceId: board.deviceId,
          ownerName: staff ? (board.owner?.name ?? null) : null,
          login: null,
        };
      }
      const id = row.subjectId;
      switch (row.subjectType) {
        case "JOB":
          return id && jobNames.has(id) ? { ...hidden, id, hidden: false, name: jobNames.get(id) ?? null } : hidden;
        case "CHAIN":
          return id && chainNames.has(id) ? { ...hidden, id, hidden: false, name: chainNames.get(id) ?? null } : hidden;
        case "USER": {
          const account = id ? accounts.get(id) : undefined;
          return account ? { ...hidden, id: account.id, hidden: false, name: account.name, login: account.email ?? account.phone } : hidden;
        }
        case "QUEUE":
        case "SYSTEM":
          return staff ? { ...hidden, id, hidden: false } : hidden;
        default:
          return hidden;
      }
    });
  }
}
