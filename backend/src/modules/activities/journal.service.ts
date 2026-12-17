import { randomUUID } from "node:crypto";

import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { ruleOf, type EntryRule } from "./activity-set.js";
import type { AssignCapturesDto, AssignedView, CorrectedView, UnassignedView } from "./dto/journal.dto.js";

/** Which action of a rule a capture answers by what it carries: the first picture whose object it shows, else the first that
 *  asks for none, else the note when it has one; null for none. */
export function stepOf(rule: EntryRule, seen: string[], spoken: boolean): number | null {
  const first = (fits: (action: EntryRule["actions"][number]) => boolean): number => rule.actions.findIndex(fits);
  const ways = [
    first((one) => one.kind === "PHOTO" && one.objects.some((name) => seen.includes(name))),
    first((one) => one.kind === "PHOTO" && one.objects.length === 0),
    spoken ? first((one) => one.kind === "NOTE") : -1,
  ];
  return ways.find((at) => at >= 0) ?? null;
}

/** The kind of work captures belong to, put right by a person: loose ones filed under one, a guided entry moved to the one it
 *  really was (KEHOACH 10.17). */
@Injectable()
export class JournalService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly bus: EventEmitter2,
  ) {}

  /** Put captures under a kind of work, each an entry of its own, so each keeps its place in the list; captures of a guided
   *  entry stay where the board put them, and one filed before moves. */
  async assign(viewer: Viewer, body: AssignCapturesDto): Promise<AssignedView> {
    const activity = await this.ruled(body.activityId);
    const found = await this.movable(viewer, body.captureIds);
    const made = found.map((one) => ({ capture: one, entryId: randomUUID() }));
    if (made.length > 0) {
      await this.db.$transaction(async (tx) => {
        await tx.journalEntry.createMany({
          data: made.map(({ capture, entryId }) => ({
            id: entryId,
            deviceId: capture.deviceId,
            ownerId: capture.ownerId,
            activityId: activity.id,
            key: activity.key,
            name: activity.name,
            rule: activity.rule as unknown as Prisma.InputJsonObject,
            state: "DONE" as const,
            startedAt: capture.listedAt,
            assignedById: viewer.userId,
          })),
        });
        await tx.$executeRaw`
          UPDATE "Capture" c SET "entryId" = v."entryId", "step" = NULL, "attempt" = NULL, "updatedAt" = now()
            FROM (VALUES ${Prisma.join(made.map(({ capture, entryId }) => Prisma.sql`(${capture.id}, ${entryId})`))}) AS v("id", "entryId")
           WHERE c."id" = v."id"`;
        await this.dropEmpty(tx, found.flatMap((one) => one.entryId ?? []));
      });
    }
    await this.record(viewer, AUDIT_ACTIONS.JOURNAL_ASSIGN, found, { activity: activity.key });
    return { captures: found.length, skipped: body.captureIds.length - found.length };
  }

  /** Say what work a guided entry really was, as when the board misheard its name: its captures stay, matched to the actions
   *  of the right one by what they show. */
  async correct(viewer: Viewer, id: string, activityId: string): Promise<CorrectedView> {
    const entry = await this.db.journalEntry.findFirst({
      where: { id, boot: { not: null }, ...(viewer.role === "USER" ? { ownerId: viewer.userId } : {}) },
      select: { name: true, deviceId: true, ownerId: true },
    });
    if (!entry) {
      throw new NotFoundException("ENTRY_NOT_FOUND");
    }
    const { rule, key, name } = await this.ruled(activityId);
    const captures = await this.db.capture.findMany({ where: { entryId: id }, select: { id: true, noteMs: true, detections: { select: { name: true } } } });
    await this.db.$transaction([
      this.db.journalEntry.update({
        where: { id },
        data: { activityId, key, name, rule: rule as unknown as Prisma.InputJsonObject, assignedById: viewer.userId },
      }),
      ...captures.map((one) =>
        this.db.capture.update({ where: { id: one.id }, data: { step: stepOf(rule, one.detections.map((box) => box.name), one.noteMs > 0), attempt: null } }),
      ),
    ]);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.JOURNAL_CORRECT,
      subject: AUDIT_SUBJECTS.ENTRY,
      subjectId: id,
      meta: { name: { from: entry.name, to: name } },
    });
    this.bus.emit(BOARD_FEED, { feed: "entry", deviceId: entry.deviceId, ownerId: entry.ownerId, active: true, body: { id } } satisfies BoardFeed);
    return { id, name };
  }

  /** Take captures a person filed back out of their kind of work. */
  async unassign(viewer: Viewer, captureIds: string[]): Promise<UnassignedView> {
    const found = (await this.movable(viewer, captureIds)).filter((one) => one.entryId !== null);
    await this.db.$transaction(async (tx) => {
      await tx.capture.updateMany({ where: { id: { in: found.map((one) => one.id) } }, data: { entryId: null, step: null, attempt: null } });
      await this.dropEmpty(tx, found.flatMap((one) => one.entryId ?? []));
    });
    await this.record(viewer, AUDIT_ACTIONS.JOURNAL_UNASSIGN, found, {});
    return { captures: found.length, skipped: captureIds.length - found.length };
  }

  private async ruled(activityId: string): Promise<{ id: string; key: string; name: string; rule: EntryRule }> {
    const activity = await this.db.activity.findUnique({ where: { id: activityId }, include: { actions: { orderBy: { position: "asc" } } } });
    if (!activity) {
      throw new BadRequestException("ACTIVITY_NOT_FOUND");
    }
    return { id: activity.id, key: activity.key, name: activity.name, rule: ruleOf(activity) };
  }

  // In the viewer's reach and in no entry a board guided.
  private movable(viewer: Viewer, ids: string[]) {
    return this.db.capture.findMany({
      where: {
        id: { in: ids },
        ...(viewer.role === "USER" ? { ownerId: viewer.userId } : {}),
        OR: [{ entryId: null }, { entry: { boot: null } }],
      },
      select: { id: true, deviceId: true, ownerId: true, listedAt: true, entryId: true },
    });
  }

  private async dropEmpty(tx: Prisma.TransactionClient, entryIds: string[]): Promise<void> {
    await tx.journalEntry.deleteMany({ where: { id: { in: entryIds }, boot: null, captures: { none: {} } } });
  }

  private async record(
    viewer: Viewer,
    action: (typeof AUDIT_ACTIONS)["JOURNAL_ASSIGN" | "JOURNAL_UNASSIGN"],
    found: { id: string; deviceId: string; ownerId: string | null }[],
    meta: Prisma.InputJsonObject,
  ): Promise<void> {
    if (found.length === 0) {
      return;
    }
    await this.audit.record({
      actorId: viewer.userId,
      action,
      subject: AUDIT_SUBJECTS.ENTRY,
      subjectId: found[0].id,
      meta: { ...meta, count: found.length, captures: found.map((one) => one.id) },
    });
    for (const one of new Map(found.map((row) => [`${row.deviceId} ${row.ownerId ?? ""}`, row])).values()) {
      this.bus.emit(BOARD_FEED, { feed: "entry", deviceId: one.deviceId, ownerId: one.ownerId, active: true, body: {} } satisfies BoardFeed);
    }
  }
}
