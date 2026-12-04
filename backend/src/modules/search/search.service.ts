import { Injectable } from "@nestjs/common";
import { Prisma, type CaptureMode, type Role } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { codeHas, codeLeads, foldedHas, foldedLeads, PrismaService } from "../../database/prisma.service.js";
import { normalPhone } from "../auth/auth.types.js";
import { CapturesService } from "../captures/captures.service.js";
import type { HitKind } from "./dto/search.dto.js";

export interface Hit {
  kind: HitKind;
  id: string;
  title: string;
  detail: string;
  href: string;
  at?: string;
  chain?: { chain: string; step: number; steps: number };
  capture?: { mode: CaptureMode; labels: string[] };
}

export interface Found {
  hits: Hit[];
  more: { kind: HitKind; href: string }[];
}

interface Pile {
  hits: Hit[];
  more: string | null;
}

const kPerKind = 5;
const kMinLength = 2;
const NONE: Pile = { hits: [], more: null };

// The pages each role opens, as frontend/lib/nav.ts lets it (KEHOACH 10.12).
const STAFF: Role[] = ["ADMIN", "ENGINEER"];
const ADMINS: Role[] = ["ADMIN"];

function anyOf(parts: (Prisma.Sql | null)[]): Prisma.Sql {
  const kept = parts.filter((part): part is Prisma.Sql => part !== null);
  return kept.length === 0 ? Prisma.sql`FALSE` : Prisma.sql`(${Prisma.join(kept, " OR ")})`;
}

function inOrder<T extends { id: string }>(ids: string[], rows: T[]): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.slice(0, kPerKind).flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

function seeAll(ids: string[], href: string): string | null {
  return ids.length > kPerKind ? href : null;
}

function runFolder(run: string): string {
  return run.split("/").at(-1) ?? run;
}

/** Records the top-bar search shows under Pages, each kind narrowed as its own list narrows it (KEHOACH 10.12). */
@Injectable()
export class SearchService {
  constructor(
    private readonly db: PrismaService,
    private readonly captures: CapturesService,
  ) {}

  async find(viewer: Viewer, typed: string, labels: string[] = []): Promise<Found> {
    const term = typed.trim().normalize("NFC");
    if (term.length < kMinLength) {
      return { hits: [], more: [] };
    }
    const piles: [HitKind, Promise<Pile>][] = [
      ["board", this.boards(viewer, term)],
      ["commandSet", this.commandSets(viewer, term)],
      ["account", this.accounts(viewer, term)],
      ["job", this.jobs(viewer, term)],
      ["trainingRun", this.trainingRuns(viewer, term)],
      ["capture", this.capturesOf(viewer, term, labels)],
    ];
    const done = await Promise.all(piles.map(async ([kind, pile]) => [kind, await pile] as const));
    return {
      hits: done.flatMap(([, pile]) => pile.hits),
      more: done.flatMap(([kind, pile]) => (pile.more ? [{ kind, href: pile.more }] : [])),
    };
  }

  private async ranked(rows: Prisma.Sql): Promise<string[]> {
    const found = await this.db.$queryRaw<{ id: string }[]>`${rows} LIMIT ${kPerKind + 1}`;
    return found.map((row) => row.id);
  }

  // A USER finds only boards given to them and taken in, as their device list shows (KEHOACH 10.4).
  private async boards(viewer: Viewer, term: string): Promise<Pile> {
    const staff = STAFF.includes(viewer.role);
    const id = Prisma.sql`d."deviceId"`;
    const name = Prisma.sql`coalesce(d."name", '')`;
    const digits = normalPhone(term);
    const scope = staff ? Prisma.sql`TRUE` : Prisma.sql`(d."ownerId" = ${viewer.userId} AND d."status" = 'ACTIVE')`;
    const ids = await this.ranked(Prisma.sql`
      SELECT d."deviceId" AS "id", (CASE WHEN ${anyOf([codeLeads(id, term), foldedLeads(name, term)])} THEN 0 ELSE 1 END) AS "rank"
        FROM "Device" d LEFT JOIN "User" u ON u."id" = d."ownerId"
       WHERE ${scope} AND ${anyOf([
         codeHas(id, term),
         foldedHas(name, term),
         staff ? foldedHas(Prisma.sql`coalesce(u."name", '')`, term) : null,
         staff ? codeHas(Prisma.sql`coalesce(u."email", '')`, term) : null,
         staff && digits ? codeHas(Prisma.sql`coalesce(u."phone", '')`, digits) : null,
       ])}
       ORDER BY "rank", d."online" DESC, d."deviceId"`);
    const rows = await this.db.device.findMany({
      where: { deviceId: { in: ids } },
      select: { deviceId: true, name: true, owner: { select: { name: true } } },
    });
    return {
      hits: inOrder(ids, rows.map((row) => ({ ...row, id: row.deviceId }))).map((row) => ({
        kind: "board",
        id: row.deviceId,
        title: row.name ?? row.deviceId,
        detail: [row.name ? row.deviceId : null, staff ? row.owner?.name : null].filter(Boolean).join(" · "),
        href: `/devices/${row.deviceId}`,
      })),
      more: seeAll(ids, `/devices?q=${encodeURIComponent(term)}`),
    };
  }

  private async commandSets(viewer: Viewer, term: string): Promise<Pile> {
    if (!STAFF.includes(viewer.role)) {
      return NONE;
    }
    const name = Prisma.sql`c."name"`;
    const ids = await this.ranked(Prisma.sql`
      SELECT c."id", (CASE WHEN ${foldedLeads(name, term)} THEN 0 ELSE 1 END) AS "rank"
        FROM "CommandSet" c
       WHERE ${foldedHas(name, term)}
       ORDER BY "rank", c."updatedAt" DESC, c."id"`);
    const rows = await this.db.commandSet.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    return {
      hits: inOrder(ids, rows).map((row) => ({ kind: "commandSet", id: row.id, title: row.name, detail: "", href: `/command-sets/${row.id}` })),
      more: seeAll(ids, `/command-sets?q=${encodeURIComponent(term)}`),
    };
  }

  // Accounts have no page of their own; a hit opens the accounts list on that one account.
  private async accounts(viewer: Viewer, term: string): Promise<Pile> {
    if (!ADMINS.includes(viewer.role)) {
      return NONE;
    }
    const name = Prisma.sql`u."name"`;
    const email = Prisma.sql`coalesce(u."email", '')`;
    const digits = normalPhone(term);
    const ids = await this.ranked(Prisma.sql`
      SELECT u."id", (CASE WHEN ${anyOf([foldedLeads(name, term), codeLeads(email, term)])} THEN 0 ELSE 1 END) AS "rank"
        FROM "User" u
       WHERE ${anyOf([foldedHas(name, term), codeHas(email, term), digits ? codeHas(Prisma.sql`coalesce(u."phone", '')`, digits) : null])}
       ORDER BY "rank", u."active" DESC, u."name", u."id"`);
    const rows = await this.db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true, phone: true } });
    return {
      hits: inOrder(ids, rows).map((row) => ({
        kind: "account",
        id: row.id,
        title: row.name,
        detail: [row.email, row.phone].filter(Boolean).join(" · "),
        href: `/users?q=${encodeURIComponent(row.email ?? row.phone ?? row.name)}`,
      })),
      more: seeAll(ids, `/users?q=${encodeURIComponent(term)}`),
    };
  }

  private async jobs(viewer: Viewer, term: string): Promise<Pile> {
    if (!STAFF.includes(viewer.role)) {
      return NONE;
    }
    const id = Prisma.sql`j."id"`;
    const goal = Prisma.sql`j."goal"`;
    const ids = await this.ranked(Prisma.sql`
      SELECT j."id", (CASE WHEN ${anyOf([codeLeads(id, term), codeLeads(goal, term)])} THEN 0 ELSE 1 END) AS "rank"
        FROM "Job" j
       WHERE ${anyOf([codeLeads(id, term), codeHas(goal, term), codeHas(Prisma.sql`array_to_string(j."newRuns", ' ')`, term)])}
       ORDER BY "rank", j."createdAt" DESC, j."id" DESC`);
    const rows = await this.db.job.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        goal: true,
        newRuns: true,
        step: true,
        createdAt: true,
        chain: { select: { chain: true, _count: { select: { jobs: true } } } },
      },
    });
    return {
      hits: inOrder(ids, rows).map((row) => ({
        kind: "job",
        id: row.id,
        title: row.goal,
        detail: row.newRuns.map(runFolder).join(" · "),
        href: `/jobs/${row.id}`,
        at: row.createdAt.toISOString(),
        ...(row.chain && row.step !== null ? { chain: { chain: row.chain.chain, step: row.step, steps: row.chain._count.jobs } } : {}),
      })),
      more: seeAll(ids, `/jobs?q=${encodeURIComponent(term)}`),
    };
  }

  private async trainingRuns(viewer: Viewer, term: string): Promise<Pile> {
    if (!STAFF.includes(viewer.role)) {
      return NONE;
    }
    const id = Prisma.sql`c."id"`;
    const model = Prisma.sql`c."chain"`;
    const ids = await this.ranked(Prisma.sql`
      SELECT c."id", (CASE WHEN ${anyOf([codeLeads(id, term), codeLeads(model, term)])} THEN 0 ELSE 1 END) AS "rank"
        FROM "Chain" c
       WHERE ${anyOf([codeLeads(id, term), codeHas(model, term), codeHas(Prisma.sql`coalesce(c."run", '')`, term)])}
       ORDER BY "rank", c."createdAt" DESC, c."id" DESC`);
    const rows = await this.db.chain.findMany({ where: { id: { in: ids } }, select: { id: true, chain: true, run: true, createdAt: true } });
    return {
      hits: inOrder(ids, rows).map((row) => ({
        kind: "trainingRun",
        id: row.id,
        title: row.chain,
        detail: row.run ? runFolder(row.run) : "",
        href: `/training/${row.id}`,
        at: row.createdAt.toISOString(),
      })),
      more: seeAll(ids, `/training?q=${encodeURIComponent(term)}`),
    };
  }

  // The Ảnh list's own search, so a hit here is a row there (KEHOACH 10.12).
  private async capturesOf(viewer: Viewer, term: string, labels: string[]): Promise<Pile> {
    const page = await this.captures.list(viewer, { search: term, labels, take: kPerKind + 1 });
    return {
      hits: page.rows.slice(0, kPerKind).map((row) => ({
        kind: "capture",
        id: row.id,
        title: row.device.name ?? row.device.deviceId,
        detail: row.device.name ? row.device.deviceId : "",
        href: `/captures/${row.id}`,
        at: row.listedAt,
        capture: { mode: row.mode, labels: [...new Set(row.boxes.map((box) => box.name))] },
      })),
      more: page.rows.length > kPerKind ? `/captures?q=${encodeURIComponent(term)}` : null,
    };
  }
}
