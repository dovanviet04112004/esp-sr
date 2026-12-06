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
  const name = held.name ?? held.email ?? held.phone ?? held.text ?? held.folder ?? held.version ?? held.code;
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

  // One query per kind for the page, so a row names the thing it is about rather than its id; a thing since deleted keeps
  // the name its own entry recorded.
  private async subjectNames(rows: AuditLog[]): Promise<Map<string, string>> {
    const idsOf = (kind: string): string[] => [...new Set(rows.filter((row) => row.subjectType === kind).map((row) => row.subjectId))];
    const some = <T>(ids: string[], read: (ids: string[]) => Promise<T[]>): Promise<T[]> => (ids.length ? read(ids) : Promise.resolve([]));
    const S = AUDIT_SUBJECTS;
    const [accounts, sets, speakers, works, phrases, jobs, chains, releases, datasets, rules, groups, samples] = await Promise.all([
      some(idsOf(S.USER), (ids) => this.db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true, phone: true } })),
      some(idsOf(S.COMMAND_SET), (ids) => this.db.commandSet.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })),
      some(idsOf(S.SPEAKER), (ids) => this.db.speaker.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } })),
      some(idsOf(S.WORK), (ids) => this.db.boardWork.findMany({ where: { id: { in: ids } }, select: { id: true, device: { select: { deviceId: true, name: true } } } })),
      some(idsOf(S.PHRASE), (ids) => this.db.phrase.findMany({ where: { id: { in: ids } }, select: { id: true, text: true } })),
      some(idsOf(S.JOB), (ids) => this.db.job.findMany({ where: { id: { in: ids } }, select: { id: true, goal: true } })),
      some(idsOf(S.CHAIN), (ids) => this.db.chain.findMany({ where: { id: { in: ids } }, select: { id: true, chain: true } })),
      some(idsOf(S.RELEASE), (ids) => this.db.release.findMany({ where: { id: { in: ids } }, select: { id: true, version: true } })),
      some(idsOf(S.DATASET), (ids) => this.db.dataset.findMany({ where: { id: { in: ids } }, select: { id: true, folder: true } })),
      some(idsOf(S.RULE), (ids) => this.db.rule.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })),
      some(idsOf(S.GROUP), (ids) => this.db.deviceGroup.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })),
      some(idsOf(S.SAMPLE), (ids) => this.db.sample.findMany({ where: { id: { in: ids } }, select: { id: true, phrase: { select: { text: true } } } })),
    ]);
    return new Map<string, string>([
      ...accounts.map((one) => [`${S.USER}/${one.id}`, one.email ?? one.phone ?? one.id] as const),
      ...sets.map((one) => [`${S.COMMAND_SET}/${one.id}`, one.name] as const),
      ...speakers.map((one) => [`${S.SPEAKER}/${one.id}`, one.name ? `${one.name} · ${one.code}` : one.code] as const),
      ...works.map((one) => [`${S.WORK}/${one.id}`, one.device.name ?? one.device.deviceId] as const),
      ...phrases.map((one) => [`${S.PHRASE}/${one.id}`, one.text] as const),
      ...jobs.map((one) => [`${S.JOB}/${one.id}`, one.goal] as const),
      ...chains.map((one) => [`${S.CHAIN}/${one.id}`, one.chain] as const),
      ...releases.map((one) => [`${S.RELEASE}/${one.id}`, one.version] as const),
      ...datasets.map((one) => [`${S.DATASET}/${one.id}`, one.folder] as const),
      ...rules.map((one) => [`${S.RULE}/${one.id}`, one.name] as const),
      ...groups.map((one) => [`${S.GROUP}/${one.id}`, one.name] as const),
      ...samples.flatMap((one) => (one.phrase ? [[`${S.SAMPLE}/${one.id}`, one.phrase.text] as const] : [])),
    ]);
  }
}
