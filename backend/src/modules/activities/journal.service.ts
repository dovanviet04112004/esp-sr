import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma, type EntryState, type JournalEntry } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo, decodeCursor, encodeCursor } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { dayWindow } from "../../common/local-day.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { CapturesService } from "../captures/captures.service.js";
import type { CaptureDetailView } from "../captures/dto/capture.dto.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { classLabels } from "./activity-lines.js";
import { ruleOf, type EntryRule } from "./activity-set.js";
import type {
  AssignCapturesDto,
  AssignedView,
  EntryActionView,
  EntryCountsView,
  EntryFilterDto,
  EntryView,
  ListEntriesDto,
  UnassignedView,
} from "./dto/journal.dto.js";

const BOARDS_SHOWN = 200;
const KINDS_SHOWN = 200;
// The counts a choice of one filter shows leave that filter out, so each option says what picking it would give.
type Facet = "state" | "activity" | "device";

// Prisma keeps DateTime as UTC in timestamp columns; an ISO instant read in UTC compares right whatever the session's zone.
function utc(at: Date): Prisma.Sql {
  return Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

/** Which action of a rule a capture put there by hand answers: the first picture whose object it shows, else the first that
 *  asks for none, else the note when it carries one; null for none. */
export function stepOf(rule: EntryRule, seen: string[], spoken: boolean): number | null {
  const first = (fits: (action: EntryRule["actions"][number]) => boolean): number => rule.actions.findIndex(fits);
  const ways = [
    first((one) => one.kind === "PHOTO" && one.objects.some((name) => seen.includes(name))),
    first((one) => one.kind === "PHOTO" && one.objects.length === 0),
    spoken ? first((one) => one.kind === "NOTE") : -1,
  ];
  return ways.find((at) => at >= 0) ?? null;
}

/** Journal entries as people read them: pieces of work with their captures, guided by a board or put together by hand
 *  (KEHOACH 10.17). */
@Injectable()
export class JournalService {
  constructor(
    private readonly db: PrismaService,
    private readonly captures: CapturesService,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
    private readonly bus: EventEmitter2,
  ) {}

  /** One page of the entries this viewer may see, newest first, each with its captures. */
  async list(viewer: Viewer, query: ListEntriesDto): Promise<Page<EntryView>> {
    const where = this.where(viewer, query);
    const after = query.cursor ? this.resume(query.cursor) : Prisma.empty;
    const [found, counted] = await Promise.all([
      this.db.$queryRaw<{ id: string }[]>`
        SELECT e."id" FROM "JournalEntry" e JOIN "Device" d ON d."deviceId" = e."deviceId"
         WHERE ${where} ${after}
         ORDER BY e."startedAt" DESC, e."id" DESC
         LIMIT ${query.take + 1}`,
      this.db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS "n" FROM (
          SELECT 1 FROM "JournalEntry" e JOIN "Device" d ON d."deviceId" = e."deviceId" WHERE ${where} LIMIT ${COUNT_CEILING + 1}
        ) t`,
    ]);
    const rows = await this.views(found.slice(0, query.take).map((row) => row.id));
    const last = rows.at(-1);
    return {
      rows,
      ...countedTo(Number(counted[0]?.n ?? 0)),
      next: found.length > query.take && last ? encodeCursor(last.startedAt, last.id) : null,
    };
  }

  async get(viewer: Viewer, id: string): Promise<EntryView> {
    const held = await this.db.journalEntry.findFirst({ where: { id, ...(viewer.role === "USER" ? { ownerId: viewer.userId } : {}) }, select: { id: true } });
    const [view] = held ? await this.views([id]) : [];
    if (!view) {
      throw new NotFoundException("ENTRY_NOT_FOUND");
    }
    return view;
  }

  async counts(viewer: Viewer, query: EntryFilterDto): Promise<EntryCountsView> {
    const from = Prisma.sql`"JournalEntry" e JOIN "Device" d ON d."deviceId" = e."deviceId"`;
    const [totals, states, activities, devices, loose] = await Promise.all([
      this.db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS "n" FROM ${from} WHERE ${this.where(viewer, query)}`,
      this.db.$queryRaw<{ key: EntryState; n: bigint }[]>`
        SELECT e."state" AS "key", count(*) AS "n" FROM ${from} WHERE ${this.where(viewer, query, "state")} GROUP BY e."state"`,
      this.db.$queryRaw<{ key: string; name: string; n: bigint }[]>`
        SELECT e."key", (array_agg(e."name" ORDER BY e."startedAt" DESC))[1] AS "name", count(*) AS "n" FROM ${from}
         WHERE ${this.where(viewer, query, "activity")} GROUP BY e."key" ORDER BY "n" DESC, e."key" LIMIT ${KINDS_SHOWN}`,
      this.db.$queryRaw<{ key: string; name: string | null; n: bigint }[]>`
        SELECT e."deviceId" AS "key", d."name", count(*) AS "n" FROM ${from} WHERE ${this.where(viewer, query, "device")}
         GROUP BY e."deviceId", d."name" ORDER BY "n" DESC, e."deviceId" LIMIT ${BOARDS_SHOWN}`,
      this.db.capture.count({ where: { entryId: null, ...(viewer.role === "USER" ? { ownerId: viewer.userId } : {}) } }),
    ]);
    const tally = { OPEN: 0, DONE: 0, STOPPED: 0, TIMEOUT: 0 };
    for (const row of states) {
      tally[row.key] = Number(row.n);
    }
    return {
      total: Number(totals[0]?.n ?? 0),
      states: tally,
      activities: activities.map((row) => ({ key: row.key, name: row.name, count: Number(row.n) })),
      devices: devices.map((row) => ({ deviceId: row.key, name: row.name, count: Number(row.n) })),
      loose,
    };
  }

  /** Put captures under a kind of work, one entry for each board they came from; captures of a guided entry stay where the
   *  board put them, and those moved leave the entry a person gave them before. */
  async assign(viewer: Viewer, body: AssignCapturesDto): Promise<AssignedView> {
    const activity = await this.db.activity.findUnique({ where: { id: body.activityId }, include: { actions: { orderBy: { position: "asc" } } } });
    if (!activity) {
      throw new BadRequestException("ACTIVITY_NOT_FOUND");
    }
    const rule = ruleOf(activity);
    const found = await this.movable(viewer, body.captureIds);
    const piles = new Map<string, typeof found>();
    for (const one of found) {
      const pile = `${one.deviceId} ${one.ownerId ?? ""}`;
      piles.set(pile, [...(piles.get(pile) ?? []), one]);
    }
    const entryIds = await this.db.$transaction(async (tx) => {
      const made: string[] = [];
      for (const pile of piles.values()) {
        const { deviceId, ownerId } = pile[0];
        const startedAt = new Date(Math.min(...pile.map((one) => one.listedAt.getTime())));
        const entry = await tx.journalEntry.create({
          data: {
            deviceId,
            ownerId,
            activityId: activity.id,
            key: activity.key,
            name: activity.name,
            rule: rule as unknown as Prisma.InputJsonObject,
            state: "DONE",
            startedAt,
            assignedById: viewer.userId,
          },
          select: { id: true },
        });
        for (const one of pile) {
          const step = stepOf(rule, one.detections.map((box) => box.name), one.noteMs > 0);
          await tx.capture.update({ where: { id: one.id }, data: { entryId: entry.id, step, attempt: null } });
        }
        made.push(entry.id);
      }
      await this.dropEmpty(tx, found.flatMap((one) => one.entryId ?? []));
      return made;
    });
    await this.record(viewer, AUDIT_ACTIONS.JOURNAL_ASSIGN, found, { activity: activity.key, entries: entryIds.length });
    return { entryIds, captures: found.length, skipped: body.captureIds.length - found.length };
  }

  /** Say what work an entry really was, as when the board misheard its name: its captures stay, matched to the actions of
   *  the right one by what they show. */
  async correct(viewer: Viewer, id: string, activityId: string): Promise<EntryView> {
    const { name: was } = await this.get(viewer, id);
    const activity = await this.db.activity.findUnique({ where: { id: activityId }, include: { actions: { orderBy: { position: "asc" } } } });
    if (!activity) {
      throw new BadRequestException("ACTIVITY_NOT_FOUND");
    }
    const rule = ruleOf(activity);
    const captures = await this.db.capture.findMany({ where: { entryId: id }, select: { id: true, noteMs: true, detections: { select: { name: true } } } });
    await this.db.$transaction([
      this.db.journalEntry.update({
        where: { id },
        data: { activityId, key: activity.key, name: activity.name, rule: rule as unknown as Prisma.InputJsonObject, assignedById: viewer.userId },
      }),
      ...captures.map((one) =>
        this.db.capture.update({ where: { id: one.id }, data: { step: stepOf(rule, one.detections.map((box) => box.name), one.noteMs > 0), attempt: null } }),
      ),
    ]);
    const entry = await this.get(viewer, id);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.JOURNAL_CORRECT,
      subject: AUDIT_SUBJECTS.ENTRY,
      subjectId: id,
      meta: { name: { from: was, to: activity.name } },
    });
    const { ownerId } = await this.db.journalEntry.findUniqueOrThrow({ where: { id }, select: { ownerId: true } });
    this.bus.emit(BOARD_FEED, { feed: "entry", deviceId: entry.device.deviceId, ownerId, active: true, body: { id } } satisfies BoardFeed);
    return entry;
  }

  /** Take captures back out of the entries a person put them in. */
  async unassign(viewer: Viewer, captureIds: string[]): Promise<UnassignedView> {
    const found = (await this.movable(viewer, captureIds)).filter((one) => one.entryId !== null);
    await this.db.$transaction(async (tx) => {
      await tx.capture.updateMany({ where: { id: { in: found.map((one) => one.id) } }, data: { entryId: null, step: null, attempt: null } });
      await this.dropEmpty(tx, found.flatMap((one) => one.entryId ?? []));
    });
    await this.record(viewer, AUDIT_ACTIONS.JOURNAL_UNASSIGN, found, {});
    return { captures: found.length, skipped: captureIds.length - found.length };
  }

  // In the viewer's reach and in no entry a board guided.
  private movable(viewer: Viewer, ids: string[]) {
    return this.db.capture.findMany({
      where: {
        id: { in: ids },
        ...(viewer.role === "USER" ? { ownerId: viewer.userId } : {}),
        OR: [{ entryId: null }, { entry: { boot: null } }],
      },
      select: { id: true, deviceId: true, ownerId: true, listedAt: true, entryId: true, noteMs: true, detections: { select: { name: true } } },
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

  private where(viewer: Viewer, query: EntryFilterDto, facet?: Facet): Prisma.Sql {
    const zone = this.config.get("APP_TIMEZONE", { infer: true });
    const parts: Prisma.Sql[] = [viewer.role === "USER" ? Prisma.sql`e."ownerId" = ${viewer.userId}` : Prisma.sql`TRUE`];
    if (query.activity && facet !== "activity") {
      parts.push(Prisma.sql`e."key" = ${query.activity}`);
    }
    if (query.state && facet !== "state") {
      parts.push(Prisma.sql`e."state" = ${query.state}::"EntryState"`);
    }
    if (query.deviceId && facet !== "device") {
      parts.push(Prisma.sql`e."deviceId" = ${query.deviceId}`);
    }
    if (query.from) {
      parts.push(Prisma.sql`e."startedAt" >= ${utc(dayWindow(query.from, zone).from)}`);
    }
    if (query.to) {
      parts.push(Prisma.sql`e."startedAt" < ${utc(dayWindow(query.to, zone).to)}`);
    }
    const term = query.search?.trim();
    if (term) {
      parts.push(Prisma.sql`(${foldedHas(Prisma.sql`e."name"`, term)}
        OR ${codeHas(Prisma.sql`e."deviceId"`, term)}
        OR ${foldedHas(Prisma.sql`coalesce(d."name", '')`, term)}
        OR EXISTS (SELECT 1 FROM "Capture" c WHERE c."entryId" = e."id" AND ${foldedHas(Prisma.sql`coalesce(c."noteText", '')`, term)}))`);
    }
    return Prisma.join(parts, " AND ");
  }

  private resume(cursor: string): Prisma.Sql {
    const key = decodeCursor(cursor);
    const at = new Date(key.sortValue);
    if (Number.isNaN(at.getTime())) {
      throw new BadRequestException("CURSOR_INVALID");
    }
    return Prisma.sql`AND (e."startedAt" < ${utc(at)} OR (e."startedAt" = ${utc(at)} AND e."id" < ${key.id}))`;
  }

  private async views(ids: string[]): Promise<EntryView[]> {
    const [rows, captures, labels] = [
      await this.db.journalEntry.findMany({ where: { id: { in: ids } }, include: { device: { select: { deviceId: true, name: true } } } }),
      await this.captures.ofEntries(ids),
      await classLabels(this.db),
    ];
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [this.viewOf(row, captures.get(id) ?? [], labels)] : [];
    });
  }

  private viewOf(
    row: JournalEntry & { device: { deviceId: string; name: string | null } },
    captures: CaptureDetailView[],
    labels: ReadonlyMap<string, string>,
  ): EntryView {
    const rule = row.rule as unknown as EntryRule;
    return {
      id: row.id,
      activityId: row.activityId,
      name: row.name,
      state: row.state,
      guided: row.boot !== null,
      corrected: row.assignedById !== null,
      startedAt: row.startedAt.toISOString(),
      device: row.device,
      actions: rule.actions.map((action, at): EntryActionView => {
        const byHand = row.assignedById !== null;
        const spoken = (one: CaptureDetailView): boolean => byHand && action.kind === "NOTE" && one.noteMs > 0;
        const tried = captures.filter((one) => one.entry?.step === at || spoken(one));
        // Put under this work by a person, no board judged it by this rule: showing the object is enough.
        const done = tried.filter((one) => byHand || action.kind === "NOTE" || one.quality?.ok === true).at(-1);
        return {
          kind: action.kind,
          objects: action.objects.map((name) => ({ name, label: labels.get(name) ?? name })),
          ok: done !== undefined,
          tries: tried.length,
          captureId: (done ?? tried.at(-1))?.id ?? null,
        };
      }),
      captures,
    };
  }
}
