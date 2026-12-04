import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type Phrase } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import type {
  CreatePhraseDto,
  ImportedPhrasesView,
  ImportPhrasesDto,
  ListPhrasesDto,
  PhraseCountsView,
  PhraseView,
  UpdatePhraseDto,
} from "./dto/phrase.dto.js";

type Counted = Phrase & { _count: { samples: number } };

/** The phrases speakers are asked to read (KEHOACH 10.5, 10.7): one with samples is switched off, never deleted. */
@Injectable()
export class PhrasesService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(query: ListPhrasesDto): Promise<Page<PhraseView>> {
    const term = query.search?.trim();
    const matched = term ? await this.matching(term) : null;
    const where: Prisma.PhraseWhereInput = {
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.active === undefined ? {} : { active: query.active }),
      ...(matched ? { id: { in: matched } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.phrase.findMany({
        where,
        orderBy: [{ kind: "asc" }, { text: "asc" }],
        skip: query.skip,
        take: query.take,
        include: { _count: { select: { samples: true } } },
      }),
      this.db.phrase.count({ where }),
    ]);
    return { rows: await this.views(rows), total };
  }

  async counts(): Promise<PhraseCountsView> {
    const grouped = await this.db.phrase.groupBy({ by: ["kind", "active"], _count: { _all: true } });
    const counts: PhraseCountsView = { all: 0, WAKE: 0, COMMAND: 0, active: 0, inactive: 0 };
    for (const row of grouped) {
      counts.all += row._count._all;
      counts[row.kind] += row._count._all;
      counts[row.active ? "active" : "inactive"] += row._count._all;
    }
    return counts;
  }

  async create(body: CreatePhraseDto, viewer: Viewer): Promise<PhraseView> {
    const phrase = await this.db.phrase
      .create({
        data: { text: body.text, kind: body.kind, commandId: body.kind === "COMMAND" ? (body.commandId ?? null) : null, createdById: viewer.userId },
        include: { _count: { select: { samples: true } } },
      })
      .catch(taken);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.PHRASE_CREATE,
      subject: AUDIT_SUBJECTS.PHRASE,
      subjectId: phrase.id,
      meta: { text: phrase.text, kind: phrase.kind },
    });
    const [view] = await this.views([phrase]);
    return view;
  }

  /** Change a phrase; its text is fixed once a sample is labelled with it, so the sample keeps what was asked. */
  async update(id: string, body: UpdatePhraseDto, viewer: Viewer): Promise<PhraseView> {
    const before = await this.db.phrase.findUnique({ where: { id }, include: { _count: { select: { samples: true } } } });
    if (!before) {
      throw new NotFoundException("PHRASE_NOT_FOUND");
    }
    if (body.text !== undefined && body.text !== before.text && before._count.samples > 0) {
      throw new ConflictException("PHRASE_HAS_SAMPLES");
    }
    const patch = {
      text: body.text,
      commandId: before.kind === "COMMAND" ? body.commandId : undefined,
      active: body.active,
    };
    const phrase = await this.db.phrase
      .update({ where: { id }, data: patch, include: { _count: { select: { samples: true } } } })
      .catch(taken);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.PHRASE_UPDATE,
      subject: AUDIT_SUBJECTS.PHRASE,
      subjectId: id,
      meta: trail(before, patch),
    });
    const [view] = await this.views([phrase]);
    return view;
  }

  async remove(id: string, viewer: Viewer): Promise<void> {
    const phrase = await this.db.phrase.findUnique({ where: { id }, include: { _count: { select: { samples: true } } } });
    if (!phrase) {
      throw new NotFoundException("PHRASE_NOT_FOUND");
    }
    if (phrase._count.samples > 0) {
      throw new ConflictException("PHRASE_HAS_SAMPLES");
    }
    await this.db.phrase.delete({ where: { id } });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.PHRASE_DELETE,
      subject: AUDIT_SUBJECTS.PHRASE,
      subjectId: id,
      meta: { text: phrase.text, kind: phrase.kind },
    });
  }

  /** Every command of a command set as a COMMAND phrase; a phrase already there with that text is kept as it is. */
  async importSet(body: ImportPhrasesDto, viewer: Viewer): Promise<ImportedPhrasesView> {
    const set = await this.db.commandSet.findUnique({ where: { id: body.commandSetId }, include: { items: { orderBy: { position: "asc" } } } });
    if (!set) {
      throw new NotFoundException("COMMAND_SET_NOT_FOUND");
    }
    const made = await this.db.phrase.createMany({
      data: set.items.map((item) => ({ text: item.text.trim().replace(/\s+/g, " "), kind: "COMMAND" as const, commandId: item.commandId, createdById: viewer.userId })),
      skipDuplicates: true,
    });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.PHRASE_IMPORT,
      subject: AUDIT_SUBJECTS.COMMAND_SET,
      subjectId: set.id,
      meta: { set: set.name, added: made.count },
    });
    return { added: made.count, kept: set.items.length - made.count };
  }

  private async views(rows: Counted[]): Promise<PhraseView[]> {
    const accepted = await this.db.sample.groupBy({
      by: ["phraseId"],
      where: { phraseId: { in: rows.map((one) => one.id) }, status: "ACCEPTED" },
      _count: { _all: true },
    });
    const acceptedOf = new Map(accepted.map((one) => [one.phraseId, one._count._all]));
    return rows.map((one) => ({
      id: one.id,
      text: one.text,
      kind: one.kind,
      commandId: one.commandId,
      active: one.active,
      samples: one._count.samples,
      accepted: acceptedOf.get(one.id) ?? 0,
      createdAt: one.createdAt.toISOString(),
    }));
  }

  private async matching(term: string): Promise<string[]> {
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT p."id" FROM "Phrase" p
       WHERE ${foldedHas(Prisma.sql`p."text"`, term)} OR ${codeHas(Prisma.sql`coalesce(p."commandId", '')`, term)}`;
    return rows.map((one) => one.id);
  }
}

// Two phrases of one kind never share a text.
function taken(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    throw new ConflictException("PHRASE_TAKEN");
  }
  throw error;
}
