import { Injectable, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { NoticeKind, NoticeLevel, Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { PrismaService } from "../../database/prisma.service.js";
import type { ListNotificationsDto, NotificationCountsView, NotificationView, NoticeTab } from "./dto/notification.dto.js";

/** The bus event a person's own news travels on; realtime sends it to that person's sockets only. */
export const USER_FEED = "feed.user";

export interface UserFeed {
  userId: string;
  feed: "notification";
  body: unknown;
}

export interface Telling {
  userId: string;
  /** RULE when left out */
  kind?: NoticeKind;
  level: NoticeLevel;
  ruleId: string | null;
  deviceId: string | null;
  detail: Prisma.InputJsonObject;
}

const HELD = { rule: { select: { id: true, name: true, trigger: true } } } as const;

function whereOf(userId: string, tab: NoticeTab | undefined): Prisma.NotificationWhereInput {
  if (tab === "todo") {
    return { userId, level: "TODO", doneAt: null };
  }
  return tab === "unread" ? { userId, readAt: null } : { userId };
}

/** What people are told (KEHOACH 10.11): written by the rules, read on the bell and /notifications by their own person. */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly db: PrismaService,
    private readonly bus: EventEmitter2,
  ) {}

  /** Tell one person; their open sockets hear of it at once. */
  async tell(telling: Telling): Promise<string> {
    const made = await this.db.notification.create({ data: { ...telling, kind: telling.kind ?? "RULE" }, select: { id: true } });
    this.bus.emit(USER_FEED, { userId: telling.userId, feed: "notification", body: { id: made.id } } satisfies UserFeed);
    return made.id;
  }

  async list(viewer: Viewer, query: ListNotificationsDto): Promise<Page<NotificationView>> {
    const where = whereOf(viewer.userId, query.tab);
    const [rows, total] = await Promise.all([
      this.db.notification.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: query.skip, take: query.take, include: HELD }),
      this.db.notification.count({ where }),
    ]);
    const names = new Map(
      (await this.db.device.findMany({ where: { deviceId: { in: rows.flatMap((one) => (one.deviceId ? [one.deviceId] : [])) } }, select: { deviceId: true, name: true } })).map(
        (one) => [one.deviceId, one.name],
      ),
    );
    return {
      rows: rows.map((one) => ({
        id: one.id,
        kind: one.kind,
        level: one.level,
        rule: one.rule,
        device: one.deviceId ? { deviceId: one.deviceId, name: names.get(one.deviceId) ?? null } : null,
        detail: one.detail as Record<string, unknown>,
        readAt: one.readAt?.toISOString() ?? null,
        doneAt: one.doneAt?.toISOString() ?? null,
        createdAt: one.createdAt.toISOString(),
      })),
      total,
    };
  }

  async counts(viewer: Viewer): Promise<NotificationCountsView> {
    const [unread, todo] = await Promise.all([
      this.db.notification.count({ where: whereOf(viewer.userId, "unread") }),
      this.db.notification.count({ where: whereOf(viewer.userId, "todo") }),
    ]);
    return { unread, todo };
  }

  async read(viewer: Viewer, id: string): Promise<NotificationCountsView> {
    await this.own(viewer, id);
    await this.db.notification.updateMany({ where: { id, readAt: null }, data: { readAt: new Date() } });
    return this.counts(viewer);
  }

  async readAll(viewer: Viewer): Promise<NotificationCountsView> {
    await this.db.notification.updateMany({ where: { userId: viewer.userId, readAt: null }, data: { readAt: new Date() } });
    return this.counts(viewer);
  }

  /** A TODO marked done leaves the Cần làm tab; it counts as read too. */
  async done(viewer: Viewer, id: string): Promise<NotificationCountsView> {
    await this.own(viewer, id);
    const now = new Date();
    await this.db.notification.updateMany({ where: { id, doneAt: null }, data: { doneAt: now } });
    await this.db.notification.updateMany({ where: { id, readAt: null }, data: { readAt: now } });
    return this.counts(viewer);
  }

  // Another person's notification answers as missing, never as forbidden: its id says nothing.
  private async own(viewer: Viewer, id: string): Promise<void> {
    if ((await this.db.notification.count({ where: { id, userId: viewer.userId } })) === 0) {
      throw new NotFoundException("NOTIFICATION_NOT_FOUND");
    }
  }
}
