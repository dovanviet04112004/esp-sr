import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@prisma/client";

import type { Env } from "../config/env.schema.js";

// A typed % or _ matches only itself: each is escaped before it reaches LIKE.
const LIKE_WILDCARDS = String.raw`([\\%_])`;
const LIKE_AS_ITSELF = String.raw`\\\1`;

/** The one Prisma connection, opened with the app and closed with it. */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService<Env, true>) {
    super({ adapter: new PrismaPg({ connectionString: config.get("DATABASE_URL", { infer: true }) }) });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

/** Text as the search compares it: lower case with its marks folded away, so "phong" finds "Phòng" (KEHOACH 10.12). */
export function folded(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`f_unaccent(lower(${column}))`;
}

function typed(term: string, fold: boolean): Prisma.Sql {
  const text = Prisma.sql`${term.normalize("NFC")}::text`;
  return Prisma.sql`regexp_replace(${fold ? folded(text) : text}, ${LIKE_WILDCARDS}::text, ${LIKE_AS_ITSELF}::text, 'g')`;
}

/** `column` holds the typed term anywhere, both folded. */
export function foldedHas(column: Prisma.Sql, term: string): Prisma.Sql {
  return Prisma.sql`${folded(column)} LIKE ('%' || ${typed(term, true)} || '%')`;
}

/** A code such as a deviceId or an email holds the typed term anywhere, case ignored. */
export function codeHas(column: Prisma.Sql, term: string): Prisma.Sql {
  return Prisma.sql`${column} ILIKE ('%' || ${typed(term, false)} || '%')`;
}

/** A word of the folded column opens with the term: what a search shows first. */
export function foldedLeads(column: Prisma.Sql, term: string): Prisma.Sql {
  const lead = typed(term, true);
  return Prisma.sql`(${folded(column)} LIKE (${lead} || '%') OR ${folded(column)} LIKE ('% ' || ${lead} || '%'))`;
}

/** A code opens with the term, case ignored. */
export function codeLeads(column: Prisma.Sql, term: string): Prisma.Sql {
  return Prisma.sql`${column} ILIKE (${typed(term, false)} || '%')`;
}

/** A Capture c whose record came and whose picture or note has not: its board sends the rest (KEHOACH 10.6). */
export const PARTS_OUT = Prisma.sql`((c."imageBytes" > 0 AND c."imageKey" IS NULL) OR (c."noteBytes" > 0 AND c."noteKey" IS NULL))`;

/** A CaptureArrival a holding a record no Capture was made of: a board sample whose recording is still out (KEHOACH 10.7). */
export const RECORD_ALONE = Prisma.sql`(a."kind" = 'RECORD' AND a."record" IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM "Capture" c
   WHERE c."deviceId" = a."deviceId" AND c."boot" = a."boot" AND c."captureSeq" = a."captureSeq" AND c."uptimeMs" = a."uptimeMs"))`;
