import { BadRequestException, ConflictException, Injectable, NotFoundException, type OnApplicationBootstrap } from "@nestjs/common";
import { Prisma, type CommandSetKind, type Phrase } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { JOURNAL_PHRASES } from "../../common/generated/journal.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { normalised } from "../commands/command-rules.js";
import {
  NO_SET,
  type AddedPhrasesView,
  type CreateManyPhrasesDto,
  type CreatePhraseDto,
  type ListPhrasesDto,
  type PhraseChoicesView,
  type PhraseCountsView,
  type PhraseSetView,
  type PhraseView,
  type UpdatePhraseDto,
} from "./dto/phrase.dto.js";

type Counted = Phrase & { _count: { samples: number }; wake: { id: string; text: string } | null };

const HELD = { _count: { select: { samples: true } }, wake: { select: { id: true, text: true } } } as const;

/** The phrases speakers are asked to read (KEHOACH 10.5, 10.7): wake words and their look-alikes kept by hand, commands
 *  following the sets; one with samples is never deleted. */
@Injectable()
export class PhrasesService implements OnApplicationBootstrap {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.follow();
  }

  async list(query: ListPhrasesDto): Promise<Page<PhraseView>> {
    const term = query.search?.trim();
    const where: Prisma.PhraseWhereInput = {
      kind: query.kind ?? { not: "PASSAGE" },
      ...(query.active === undefined ? {} : { active: query.active }),
      ...(query.wakeId ? { wakeId: query.wakeId } : {}),
      AND: [...(term ? [{ id: { in: await this.matching(term) } }] : []), ...(query.setId ? [{ id: { in: await this.inSet(query.setId) } }] : [])],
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

  /** How many phrases there are to record, and how many of them each set listens for. */
  async counts(): Promise<PhraseCountsView> {
    const [wakes, commands, sets] = [
      await this.db.phrase.count({ where: { kind: "WAKE", active: true } }),
      await this.db.phrase.findMany({ where: { kind: "COMMAND" }, select: { text: true } }),
      await this.heard(),
    ];
    const known = new Set(commands.map((one) => normalised(one.text)));
    const perSet = sets.map(({ id, name, lines }) => ({ id, name, count: new Set(lines.map((line) => normalised(line.text)).filter((key) => known.has(key))).size }));
    const used = new Set(sets.flatMap((set) => set.lines.map((line) => normalised(line.text))));
    const listened = commands.filter((one) => used.has(normalised(one.text))).length;
    return { toRecord: wakes + listened, wakes, commands: listened, unused: commands.length - listened, sets: perSet };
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
    // The passages change together, in their order, through PUT /phrases/passages (KEHOACH 10.18).
    if (before.kind === "PASSAGE") {
      throw new ConflictException("PHRASE_IS_PASSAGE");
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
    if (phrase.kind === "PASSAGE") {
      throw new ConflictException("PHRASE_IS_PASSAGE");
    }
    if (phrase._count.samples > 0) {
      throw new ConflictException("PHRASE_HAS_SAMPLES");
    }
    if ((await this.db.phrase.count({ where: { wakeId: id } })) > 0) {
      throw new ConflictException("PHRASE_HAS_NEAR");
    }
    if (phrase.kind === "COMMAND" && (await this.setsByText()).has(normalised(phrase.text))) {
      throw new ConflictException("PHRASE_IN_SET");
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
  async createMany(body: CreateManyPhrasesDto, viewer: Viewer): Promise<AddedPhrasesView> {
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

  /** Every phrase some set has its boards listen for is one to record (KEHOACH 10.7): those not there yet are added. Called
   *  when a set or a kind of work is saved; none is taken away, as a phrase keeps its samples once no set has it. */
  async follow(): Promise<void> {
    const held = await this.db.phrase.findMany({ where: { kind: "COMMAND" }, select: { text: true } });
    const known = new Set(held.map((one) => normalised(one.text)));
    const missing = new Map((await this.heard()).flatMap((set) => set.lines).filter((line) => !known.has(normalised(line.text))).map((line) => [normalised(line.text), line]));
    if (missing.size > 0) {
      await this.db.phrase.createMany({ data: [...missing.values()].map((line) => ({ ...line, kind: "COMMAND" as const })), skipDuplicates: true });
    }
  }

  /** What a piece of recording work is picked from: the wake words in use with their look-alikes counted, then every set
   *  with the phrases its boards listen for. A phrase two sets share carries one id. */
  async choices(): Promise<PhraseChoicesView> {
    const rows = await this.db.phrase.findMany({ where: { OR: [{ kind: "WAKE", active: true }, { kind: "COMMAND" }] }, orderBy: { text: "asc" }, include: HELD });
    const views = await this.views(rows);
    const byText = new Map(views.filter((one) => one.kind === "COMMAND").map((one) => [normalised(one.text), one]));
    const choice = ({ id, text, near, accepted }: PhraseView) => ({ id, text, near, accepted });
    return {
      wakes: views.filter((one) => one.kind === "WAKE").map(choice),
      sets: (await this.heard()).map(({ lines, ...set }) => {
        const own = new Map(lines.flatMap((line) => byText.get(normalised(line.text)) ?? []).map((one) => [one.id, choice(one)]));
        return { ...set, phrases: [...own.values()] };
      }),
    };
  }

  // What the boards of each set listen for: its commands, or what begins each kind of work and the words said within one.
  private async heard(): Promise<{ id: string; name: string; kind: CommandSetKind; lines: { text: string; commandId: string }[] }[]> {
    const sets = await this.db.commandSet.findMany({
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        kind: true,
        items: { orderBy: { position: "asc" }, select: { text: true, commandId: true } },
        activities: { orderBy: { activity: { createdAt: "asc" } }, select: { activity: { select: { key: true, phrase: true } } } },
      },
    });
    const words = JOURNAL_PHRASES.map((one) => ({ text: one.text, commandId: one.id }));
    return sets.map(({ items, activities, ...set }) => ({
      ...set,
      lines: [
        ...activities.map(({ activity }) => ({ text: activity.phrase, commandId: activity.key })),
        ...(activities.length > 0 ? words : []),
        ...items.map((item) => ({ text: item.text.trim().replace(/\s+/g, " "), commandId: item.commandId })),
      ],
    }));
  }

  // The sets a COMMAND phrase is listened for in, by the phrase as boards compare lines.
  private async setsByText(): Promise<Map<string, PhraseSetView[]>> {
    const held = new Map<string, PhraseSetView[]>();
    for (const { id, name, lines } of await this.heard()) {
      for (const key of new Set(lines.map((line) => normalised(line.text)))) {
        held.set(key, [...(held.get(key) ?? []), { id, name }]);
      }
    }
    return held;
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
    const [accepted, near, sets] = await Promise.all([
      this.db.sample.groupBy({ by: ["phraseId"], where: { phraseId: { in: ids }, status: "ACCEPTED" }, _count: { _all: true } }),
      this.db.phrase.groupBy({ by: ["wakeId"], where: { wakeId: { in: ids }, active: true }, _count: { _all: true } }),
      this.setsByText(),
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
      sets: one.kind === "COMMAND" ? (sets.get(normalised(one.text)) ?? []) : [],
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

  private async inSet(setId: string): Promise<string[]> {
    const [rows, sets] = [await this.db.phrase.findMany({ where: { kind: "COMMAND" }, select: { id: true, text: true } }), await this.setsByText()];
    const held = (text: string) => sets.get(normalised(text)) ?? [];
    return rows.filter((one) => (setId === NO_SET ? held(one.text).length === 0 : held(one.text).some((set) => set.id === setId))).map((one) => one.id);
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
