import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AuditLog, Prisma } from "@prisma/client";

import { COUNT_CEILING, countedTo, nextCursor, resumeAfter } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { dayWindow } from "../../common/local-day.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS, type AuditAction, type AuditSubject } from "./audit-actions.js";
import type { AuditQueryDto, AuditView, AuditVocabularyView } from "./dto/audit.dto.js";

export interface AuditEntry {
  actorId?: string;
  action: AuditAction;
  subject: AuditSubject;
  subjectId: string;
  meta?: Prisma.InputJsonValue;
}

type Scalar = string | number | boolean | null;

function asScalar(value: unknown): Scalar {
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === "number" || typeof value === "boolean" ? value : String(value);
}

/** Each field a patch moved, as a from and to pair. */
export function trail(before: object, patch: object): Prisma.InputJsonObject {
  const held = before as Record<string, unknown>;
  const moved: Record<string, { from: Scalar; to: Scalar }> = {};
  for (const [key, to] of Object.entries(patch)) {
    if (to !== undefined && asScalar(held[key]) !== asScalar(to)) {
      moved[key] = { from: asScalar(held[key]), to: asScalar(to) };
    }
  }
  return moved;
}

// A thing since deleted has no row to name it; its create and delete entries still carry the name it had.
function namedIn(meta: Prisma.JsonValue): string | null {
  const held = meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {};
  const name = held.name ?? held.email ?? held.phone;
  return typeof name === "string" ? name : null;
}

@Injectable()
export class AuditService {
  private readonly log = new Logger(AuditService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Record one action; a failure here never fails the work it describes. */
  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.db.auditLog.create({
        data: {
          actorId: entry.actorId ?? null,
          action: entry.action,
          subjectType: entry.subject,
          subjectId: entry.subjectId,
          ...(entry.meta === undefined ? {} : { meta: entry.meta }),
        },
      });
    } catch (error) {
      this.log.error(`audit row lost: ${entry.action} ${entry.subject} ${entry.subjectId}: ${String(error)}`);
    }
  }

  /** Read it the way somebody traces back: one thing, or one person's doing, over some days; newest first (KEHOACH 10.12). */
  async list(query: AuditQueryDto): Promise<Page<AuditView>> {
    const zone = this.config.get("APP_TIMEZONE", { infer: true });
    const where: Prisma.AuditLogWhereInput = {
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.subjectType ? { subjectType: query.subjectType } : {}),
      ...(query.subjectId ? { subjectId: query.subjectId } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.from || query.to
        ? {
            ts: {
              ...(query.from ? { gte: dayWindow(query.from, zone).from } : {}),
              ...(query.to ? { lt: dayWindow(query.to, zone).to } : {}),
            },
          }
        : {}),
    };
    const resumed: Prisma.AuditLogWhereInput = query.cursor
      ? { AND: [where, resumeAfter("ts", "desc", query.cursor, { id: "bigint" })] }
      : where;
    const [fetched, found] = await Promise.all([
      this.db.auditLog.findMany({
        where: resumed,
        take: query.take + 1,
        orderBy: [{ ts: "desc" }, { id: "desc" }],
        include: { actor: { select: { id: true, email: true, phone: true, name: true } } },
      }),
      this.db.auditLog.count({ where, take: COUNT_CEILING + 1 }),
    ]);
    const rows = fetched.slice(0, query.take);
    const names = await this.subjectNames(rows);
    return {
      rows: rows.map((row) => ({
        id: row.id.toString(),
        ts: row.ts.toISOString(),
        action: row.action,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        subjectName: names.get(`${row.subjectType}/${row.subjectId}`) ?? namedIn(row.meta),
        meta: (row.meta as object | null) ?? null,
        actor: row.actor,
      })),
      ...countedTo(found),
      next: nextCursor(fetched, query.take, (row) => row.ts),
    };
  }

  /** Every action and subject a row may name, for the filters. */
  vocabulary(): AuditVocabularyView {
    return { actions: Object.values(AUDIT_ACTIONS), subjects: Object.values(AUDIT_SUBJECTS) };
  }

  // One query per kind for the page, so a row names the thing it is about rather than its id.
  private async subjectNames(rows: AuditLog[]): Promise<Map<string, string>> {
    const idsOf = (kind: string): string[] => [...new Set(rows.filter((row) => row.subjectType === kind).map((row) => row.subjectId))];
    const userIds = idsOf(AUDIT_SUBJECTS.USER);
    const setIds = idsOf(AUDIT_SUBJECTS.COMMAND_SET);
    const [accounts, sets] = await Promise.all([
      userIds.length ? this.db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true, phone: true } }) : [],
      setIds.length ? this.db.commandSet.findMany({ where: { id: { in: setIds } }, select: { id: true, name: true } }) : [],
    ]);
    return new Map([
      ...accounts.map((one) => [`${AUDIT_SUBJECTS.USER}/${one.id}`, one.email ?? one.phone ?? one.id] as const),
      ...sets.map((one) => [`${AUDIT_SUBJECTS.COMMAND_SET}/${one.id}`, one.name] as const),
    ]);
  }
}
