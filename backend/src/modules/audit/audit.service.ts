import { Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { PrismaService } from "../../database/prisma.service.js";
import type { AuditAction, AuditSubject } from "./audit-actions.js";
import type { AuditPageView, AuditQueryDto, AuditView } from "./dto/audit.dto.js";

const PAGE_DEFAULT = 50;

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

@Injectable()
export class AuditService {
  private readonly log = new Logger(AuditService.name);

  constructor(private readonly db: PrismaService) {}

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

  /** One page, newest first. */
  async list(query: AuditQueryDto): Promise<AuditPageView> {
    const limit = query.limit ?? PAGE_DEFAULT;
    const rows = await this.db.auditLog.findMany({
      where: {
        ...(query.actorId ? { actorId: query.actorId } : {}),
        ...(query.subjectType ? { subjectType: query.subjectType } : {}),
        ...(query.subjectId ? { subjectId: query.subjectId } : {}),
        ...(query.before ? { id: { lt: BigInt(query.before) } } : {}),
      },
      orderBy: { id: "desc" },
      take: limit + 1,
      include: { actor: { select: { id: true, email: true, name: true } } },
    });
    const items: AuditView[] = rows.slice(0, limit).map((row) => ({
      id: row.id.toString(),
      ts: row.ts.toISOString(),
      action: row.action,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      meta: (row.meta as object | null) ?? null,
      actor: row.actor,
    }));
    return { items, next: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }
}
