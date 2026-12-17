import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type Phrase } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { JOURNAL_PHRASES } from "../../common/generated/journal.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import type {
  CreateManyPhrasesDto,
  CreatePhraseDto,
  ImportedPhrasesView,
  ImportPhrasesDto,
  ListPhrasesDto,
  PhraseCountsView,
  PhraseView,
  UpdatePhraseDto,
} from "./dto/phrase.dto.js";

type Counted = Phrase & { _count: { samples: number }; wake: { id: string; text: string } | null };

const HELD = { _count: { select: { samples: true } }, wake: { select: { id: true, text: true } } } as const;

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
      ...(query.wakeId ? { wakeId: query.wakeId } : {}),
      ...(matched ? { id: { in: matched } } : {}),
    };
    if (query.sort === "fewest") {
      return this.fewestFirst(where, query.skip, query.take);
    }
    const [rows, total] = await Promise.all([
      this.db.phrase.findMany({
        where,
        orderBy: [{ kind: "asc" }, { text: "asc" }],
        skip: query.skip,
        take: query.take,
        include: HELD,
      }),
      this.db.phrase.count({ where }),
    ]);
    return { rows: await this.views(rows), total };
  }

  async counts(): Promise<PhraseCountsView> {
    const grouped = await this.db.phrase.groupBy({ by: ["kind", "active"], _count: { _all: true } });
    const counts: PhraseCountsView = { all: 0, WAKE: 0, WAKE_NEAR: 0, COMMAND: 0, active: 0, inactive: 0 };
    for (const row of grouped) {
      counts.all += row._count._all;
      counts[row.kind] += row._count._all;
      counts[row.active ? "active" : "inactive"] += row._count._all;
    }
    return counts;
  }

  async create(body: CreatePhraseDto, viewer: Viewer): Promise<PhraseView> {
    const wakeId = await this.wakeOf(body.kind, body.wakeId);
    const phrase = await this.db.phrase
      .create({
        data: {
          text: body.text,
          kind: body.kind,
          commandId: body.kind === "COMMAND" ? (body.commandId ?? null) : null,
          wakeId,
          createdById: viewer.userId,
        },
        include: HELD,
      })
      .catch(taken);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.PHRASE_CREATE,
      subject: AUDIT_SUBJECTS.PHRASE,
      subjectId: phrase.id,
      meta: { text: phrase.text, kind: phrase.kind, ...(phrase.wake ? { wake: phrase.wake.text } : {}) },
    });
    const [view] = await this.views([phrase]);
    return view;
  }

  /** Change a phrase; its text is fixed once a sample is labelled with it, so the sample keeps what was asked. */
  async update(id: string, body: UpdatePhraseDto, viewer: Viewer): Promise<PhraseView> {
    const before = await this.db.phrase.findUnique({ where: { id }, include: HELD });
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
      wakeId: body.wakeId === undefined ? undefined : await this.wakeOf(before.kind, body.wakeId),
    };
    const phrase = await this.db.phrase
      .update({ where: { id }, data: patch, include: HELD })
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
    const phrase = await this.db.phrase.findUnique({ where: { id }, include: HELD });
    if (!phrase) {
      throw new NotFoundException("PHRASE_NOT_FOUND");
    }
    if (phrase._count.samples > 0) {
      throw new ConflictException("PHRASE_HAS_SAMPLES");
    }
    if ((await this.db.phrase.count({ where: { wakeId: id } })) > 0) {
      throw new ConflictException("PHRASE_HAS_NEAR");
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

  /** Many phrases of one kind, one per line, each through create; a line already there is kept (KEHOACH 10.12). */
  async createMany(body: CreateManyPhrasesDto, viewer: Viewer): Promise<ImportedPhrasesView> {
    const texts = [...new Set(body.texts.map((one) => one.trim().replace(/\s+/g, " ")).filter((one) => one.length > 0))];
    let added = 0;
    for (const text of texts) {
      try {
        await this.create({ text, kind: body.kind, wakeId: body.wakeId }, viewer);
        added += 1;
      } catch (error) {
        if (!(error instanceof ConflictException)) {
          throw error;
        }
      }
    }
    return { added, kept: texts.length - added };
  }

  /** Everything a set's boards listen for as COMMAND phrases: its commands, or what begins each kind of work and the words
   *  said within one (KEHOACH 10.17); a phrase already there with that text is kept as it is. */
  async importSet(body: ImportPhrasesDto, viewer: Viewer): Promise<ImportedPhrasesView> {
    const set = await this.db.commandSet.findUnique({
      where: { id: body.commandSetId },
      include: { items: { orderBy: { position: "asc" } }, activities: { select: { activity: { select: { key: true, phrase: true } } } } },
    });
    if (!set) {
      throw new NotFoundException("COMMAND_SET_NOT_FOUND");
    }
    const heard = new Map<string, string>([
      ...(set.activities.length > 0 ? JOURNAL_PHRASES.map((one) => [one.text, one.id] as const) : []),
      ...set.activities.map(({ activity }) => [activity.phrase, activity.key] as const),
      ...set.items.map((item) => [item.text.trim().replace(/\s+/g, " "), item.commandId] as const),
    ]);
    const made = await this.db.phrase.createMany({
      data: [...heard].map(([text, commandId]) => ({ text, kind: "COMMAND" as const, commandId, createdById: viewer.userId })),
      skipDuplicates: true,
    });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.PHRASE_IMPORT,
      subject: AUDIT_SUBJECTS.COMMAND_SET,
      subjectId: set.id,
      meta: { set: set.name, added: made.count },
    });
    return { added: made.count, kept: heard.size - made.count };
  }

  /** The wake phrase a phrase of kind belongs to: required of WAKE_NEAR and refused of any other kind (KEHOACH 10.5). */
  private async wakeOf(kind: Phrase["kind"], wakeId: string | undefined): Promise<string | null> {
    if (kind !== "WAKE_NEAR") {
      if (wakeId !== undefined) {
        throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["wakeId"] });
      }
      return null;
    }
    if (wakeId === undefined) {
      throw new BadRequestException("PHRASE_WAKE_REQUIRED");
    }
    const wake = await this.db.phrase.findUnique({ where: { id: wakeId }, select: { kind: true } });
    if (wake?.kind !== "WAKE") {
      throw new BadRequestException("PHRASE_WAKE_INVALID");
    }
    return wakeId;
  }

  private async views(rows: Counted[]): Promise<PhraseView[]> {
    const ids = rows.map((one) => one.id);
    const [accepted, near] = await Promise.all([
      this.db.sample.groupBy({ by: ["phraseId"], where: { phraseId: { in: ids }, status: "ACCEPTED" }, _count: { _all: true } }),
      this.db.phrase.groupBy({ by: ["wakeId"], where: { wakeId: { in: ids } }, _count: { _all: true } }),
    ]);
    const acceptedOf = new Map(accepted.map((one) => [one.phraseId, one._count._all]));
    const nearOf = new Map(near.map((one) => [one.wakeId, one._count._all]));
    return rows.map((one) => ({
      id: one.id,
      text: one.text,
      kind: one.kind,
      commandId: one.commandId,
      wake: one.wake,
      near: nearOf.get(one.id) ?? 0,
      active: one.active,
      samples: one._count.samples,
      accepted: acceptedOf.get(one.id) ?? 0,
      createdAt: one.createdAt.toISOString(),
    }));
  }

  private async fewestFirst(where: Prisma.PhraseWhereInput, skip: number, take: number): Promise<Page<PhraseView>> {
    const [all, total] = await Promise.all([this.db.phrase.findMany({ where, select: { id: true, kind: true, text: true } }), this.db.phrase.count({ where })]);
    const accepted = await this.db.sample.groupBy({
      by: ["phraseId"],
      where: { phraseId: { in: all.map((one) => one.id) }, status: "ACCEPTED" },
      _count: { _all: true },
    });
    const acceptedOf = new Map(accepted.map((one) => [one.phraseId, one._count._all]));
    const order = all
      .sort((a, b) => (acceptedOf.get(a.id) ?? 0) - (acceptedOf.get(b.id) ?? 0) || a.kind.localeCompare(b.kind) || a.text.localeCompare(b.text, "vi"))
      .slice(skip, skip + take)
      .map((one) => one.id);
    const rows = await this.db.phrase.findMany({ where: { id: { in: order } }, include: HELD });
    const position = new Map(order.map((id, index) => [id, index]));
    rows.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
    return { rows: await this.views(rows), total };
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
