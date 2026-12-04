import { Injectable } from "@nestjs/common";
import { Prisma, type Role } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { codeHas, codeLeads, foldedHas, foldedLeads, PrismaService } from "../../database/prisma.service.js";
import { normalPhone } from "../auth/auth.types.js";
import type { HitKind } from "./dto/search.dto.js";

export interface Hit {
  kind: HitKind;
  id: string;
  title: string;
  detail: string;
  href: string;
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

/** Records the top-bar search shows under Pages, each kind narrowed as its own list narrows it (KEHOACH 10.12). */
@Injectable()
export class SearchService {
  constructor(private readonly db: PrismaService) {}

  async find(viewer: Viewer, typed: string): Promise<Found> {
    const term = typed.trim().normalize("NFC");
    if (term.length < kMinLength) {
      return { hits: [], more: [] };
    }
    const piles: [HitKind, Promise<Pile>][] = [
      ["board", this.boards(viewer, term)],
      ["commandSet", this.commandSets(viewer, term)],
      ["account", this.accounts(viewer, term)],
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
}
