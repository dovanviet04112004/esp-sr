import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { activitySetSchema, type ActivitySetPayload } from "../../common/generated/activity_set.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import { JOURNAL_LINES, JOURNAL_OTHER_KEY, JOURNAL_WORD_IDS, type JournalLineKey } from "../../common/generated/journal.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import type { SentRules } from "../captures/entries.js";
import { nextVersion, normalised } from "../commands/command-rules.js";
import { featuresOf, withFeature } from "../devices/features.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { PhrasesService } from "../phrases/phrases.service.js";
import type { VoiceStandingView } from "../voices/dto/voice.dto.js";
import { VoicesService } from "../voices/voices.service.js";
import { activitiesIn, classLabels, lineFault, linesOf, sharedLines, spokenLine, visionClasses, wantedLines, type WholeActivity } from "./activity-lines.js";
import { boardSet, digestOf, keyOf, objectsOf, ruleOf, type BoardSet, type PhotoCheck } from "./activity-set.js";
import type {
  ActivityActionDto,
  ActivityLineDto,
  ActivityListView,
  ActivityOptionsView,
  ActivityView,
  BoardActivitiesView,
  ClipCountView,
  CreateActivityDto,
  ObjectChoicesView,
  SaveSharedLinesDto,
  SharedLinesView,
  SpokenLineView,
  UpdateActivityDto,
} from "./dto/activity.dto.js";

const VERSION_MAX = activitySetSchema.shape.version.maxValue ?? Number.MAX_SAFE_INTEGER;
// What one activity_set holds, by the contract (KEHOACH 3.22).
export const ACTIVITIES_MAX = 12;
const OBJECTS_MAX = 16;
// Kinds of work are named by people one by one: past this the page is not a list any more.
const ROWS_MAX = 60;
const BOARDS_NAMED = 5;

const WHOLE = {
  actions: { orderBy: { position: "asc" } },
  sets: { select: { set: { select: { id: true, name: true } } }, orderBy: { set: { name: "asc" } } },
  _count: { select: { entries: true } },
} as const satisfies Prisma.ActivityInclude;
type Held = Prisma.ActivityGetPayload<{ include: typeof WHOLE }>;

/** A board as a set is sent to it. */
export const ACTIVITY_TARGET = {
  deviceId: true,
  board: true,
  features: true,
  activitiesVersion: true,
  activitiesDigest: true,
} as const satisfies Prisma.DeviceSelect;
export type ActivityTarget = Prisma.DeviceGetPayload<{ select: typeof ACTIVITY_TARGET }>;

/** What boards of one command set are sent now, its mark, and the names and rules it was built from. */
export interface CurrentSet {
  set: BoardSet;
  digest: string;
  sent: SentRules;
}

/** The say… fields of a body as they are kept: in spoken form, null for the template, left out when the body says nothing.
 *  @throws BadRequestException LINE_CHARS or LINE_LONG naming the fields */
export function worded<K extends string>(body: Partial<Record<K, string | null>>, keys: readonly K[], at = ""): Partial<Record<K, string | null>> {
  const kept: Partial<Record<K, string | null>> = {};
  for (const key of keys) {
    const given = body[key];
    if (given === undefined) {
      continue;
    }
    const line = given === null || given.trim() === "" ? null : spokenLine(given);
    const fault = line === null ? null : lineFault(line);
    if (fault) {
      throw new BadRequestException({ message: fault, fields: [`${at}${key}`] });
    }
    kept[key] = line;
  }
  return kept;
}

function actionsOf(actions: ActivityActionDto[]): (Prisma.ActivityActionCreateManyActivityInput & { objects: string[] })[] {
  return actions.map((action, position) => ({
    position,
    kind: action.kind,
    ...(action.kind === "NOTE"
      ? { objects: [], checks: [], skipAfter: null }
      : { objects: action.objects ?? [], checks: action.checks ?? [], skipAfter: action.skipAfter ?? null }),
    ...worded(action, action.kind === "NOTE" ? ["sayAsk"] : ["sayAsk", "sayMissing"], `actions.${position}.`),
  }));
}

/** A line and where its clip stands; a line nobody has asked for yet waits like any other. */
export function spokenBy(standings: ReadonlyMap<string, VoiceStandingView>, text: string): SpokenLineView {
  return { text, voice: standings.get(text) ?? { id: null, state: "QUEUED", seconds: null, link: null, error: null } };
}

/** The kinds of work, the lines they speak, and the activity_set a command set's boards are sent (KEHOACH 10.17). */
@Injectable()
export class ActivitiesService {
  constructor(
    private readonly db: PrismaService,
    private readonly mqtt: MqttService,
    private readonly voices: VoicesService,
    private readonly phrases: PhrasesService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<ActivityListView> {
    const rows = await this.db.activity.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: WHOLE });
    const [labels, wanted] = [await classLabels(this.db), await wantedLines(this.db)];
    const standings = await this.voices.standings([...new Set([...wanted, ...rows.flatMap((row) => this.said(row, labels))])]);
    const states = wanted.map((line) => standings.get(line)?.state);
    return {
      rows: rows.map((row) => this.viewOf(row, labels, standings)),
      voice: {
        on: this.voices.workerOn,
        waiting: states.filter((state) => state === "QUEUED" || state === "MAKING").length,
        failed: states.filter((state) => state === "FAILED").length,
      },
    };
  }

  async get(id: string): Promise<ActivityView> {
    const [row, labels] = [await this.held(id), await classLabels(this.db)];
    return this.viewOf(row, labels, await this.voices.standings(this.said(row, labels)));
  }

  /** The kinds of work, short, for every role: a filter's choices, and a hint when captures are put under one. */
  async options(): Promise<ActivityOptionsView> {
    const rows = await this.db.activity.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { actions: true } });
    return { rows: rows.map((row) => ({ id: row.id, key: row.key, name: row.name, phrase: row.phrase, objects: objectsOf([row]) })) };
  }

  async create(body: CreateActivityDto, viewer: Viewer): Promise<ActivityView> {
    const name = body.name.trim();
    const key = keyOf(name);
    if (key === "") {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["name"] });
    }
    const data = { name, phrase: normalised(body.phrase), ...worded(body, ["sayOpen", "sayDone"]) };
    const actions = actionsOf(body.actions);
    if ((await this.db.activity.count()) >= ROWS_MAX) {
      throw new ConflictException("ACTIVITY_TOO_MANY");
    }
    await this.known(objectsOf([{ actions }]));
    await this.unique({ key, ...data }, null);
    const made = await this.db
      .$transaction(async (tx) => {
        const row = await tx.activity.create({ data: { key, ...data, actions: { createMany: { data: actions } } } });
        await this.putIn(tx, row.id, body.setIds ?? []);
        return row;
      })
      .catch(taken);
    await this.phrases.follow();
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.ACTIVITY_CREATE,
      subject: AUDIT_SUBJECTS.ACTIVITY,
      subjectId: made.id,
      meta: { name, key, phrase: data.phrase, actions: actions.length, sets: body.setIds?.length ?? 0 },
    });
    return this.get(made.id);
  }

  async update(id: string, body: UpdateActivityDto, viewer: Viewer): Promise<ActivityView> {
    const before = await this.held(id);
    const patch = {
      name: body.name?.trim(),
      phrase: body.phrase === undefined ? undefined : normalised(body.phrase),
      ...worded(body, ["sayOpen", "sayDone"]),
    };
    const actions = body.actions && actionsOf(body.actions);
    if (before.key === JOURNAL_OTHER_KEY && body.setIds && before.sets.some((one) => !body.setIds?.includes(one.set.id))) {
      throw new ConflictException("ACTIVITY_BUILT_IN");
    }
    await this.known(objectsOf(actions ? [{ actions }] : []).filter((name) => !objectsOf([before]).includes(name)));
    await this.unique(patch, id);
    await this.db
      .$transaction(async (tx) => {
        if (actions) {
          await tx.activityAction.deleteMany({ where: { activityId: id } });
          await tx.activityAction.createMany({ data: actions.map((action) => ({ ...action, activityId: id })) });
        }
        await tx.activity.update({ where: { id }, data: { ...patch, updatedAt: new Date() } });
        await this.putIn(tx, id, body.setIds ?? before.sets.map((one) => one.set.id));
      })
      .catch(taken);
    await this.phrases.follow();
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.ACTIVITY_UPDATE,
      subject: AUDIT_SUBJECTS.ACTIVITY,
      subjectId: id,
      meta: {
        ...trail(before, patch),
        ...(actions ? { actions: { from: before.actions.length, to: actions.length } } : {}),
        ...(body.setIds ? { sets: { from: before.sets.length, to: body.setIds.length } } : {}),
      },
    });
    return this.get(id);
  }

  /** Word one line of a kind of work, or give it back to the template with null. */
  async setLine(id: string, { slot, action, text }: ActivityLineDto, viewer: Viewer): Promise<ActivityView> {
    const before = await this.held(id);
    const line = text ?? null;
    if (slot === "OPEN" || slot === "DONE") {
      return this.update(id, slot === "OPEN" ? { sayOpen: line } : { sayDone: line }, viewer);
    }
    if (action === undefined || action >= before.actions.length) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["action"] });
    }
    const actions = before.actions.map((one, at) => ({
      kind: one.kind,
      objects: one.objects,
      checks: one.checks as PhotoCheck[],
      skipAfter: one.skipAfter,
      sayAsk: slot === "ASK" && at === action ? line : one.sayAsk,
      sayMissing: slot === "MISSING" && at === action ? line : one.sayMissing,
    }));
    return this.update(id, { actions }, viewer);
  }

  /** Journal entries of the kind of work stay, with its name and rules of their own time; the sets that held it lose it.
   *  @throws ConflictException ACTIVITY_BUILT_IN for the one a board's button begins (KEHOACH 10.17) */
  async remove(id: string, viewer: Viewer): Promise<void> {
    const { name, key, sets } = await this.held(id);
    if (key === JOURNAL_OTHER_KEY) {
      throw new ConflictException("ACTIVITY_BUILT_IN");
    }
    await this.db.$transaction([
      this.db.commandSet.updateMany({ where: { id: { in: sets.map((one) => one.set.id) } }, data: { updatedAt: new Date() } }),
      this.db.activity.delete({ where: { id } }),
    ]);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.ACTIVITY_DELETE,
      subject: AUDIT_SUBJECTS.ACTIVITY,
      subjectId: id,
      meta: { name, key },
    });
  }

  async shared(): Promise<SharedLinesView> {
    const lines = await sharedLines(this.db);
    const standings = await this.voices.standings(Object.values(lines));
    return {
      rows: (Object.keys(JOURNAL_LINES) as JournalLineKey[]).map((key) => ({ key, original: JOURNAL_LINES[key], ...spokenBy(standings, lines[key]) })),
    };
  }

  async saveShared(body: SaveSharedLinesDto, viewer: Viewer): Promise<SharedLinesView> {
    const before = await sharedLines(this.db);
    const patch = body.lines.map(({ key, text }, at) => ({ key, text: worded({ text: text ?? null }, ["text"], `lines.${at}.`).text ?? null }));
    await this.db.$transaction([
      ...patch.map(({ key, text }) =>
        text === null || text === JOURNAL_LINES[key]
          ? this.db.journalLine.deleteMany({ where: { key } })
          : this.db.journalLine.upsert({ where: { key }, create: { key, text }, update: { text } }),
      ),
      this.db.commandSet.updateMany({ where: { activities: { some: {} } }, data: { updatedAt: new Date() } }),
    ]);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.ACTIVITY_LINES,
      subject: AUDIT_SUBJECTS.ACTIVITY,
      subjectId: "lines",
      meta: trail(before, Object.fromEntries(patch.map(({ key, text }) => [key, text ?? JOURNAL_LINES[key]]))),
    });
    return this.shared();
  }

  /** The classes of every released vision image, so that a set can be made ahead of its model (KEHOACH 10.10), with the
   *  camera boards running an image that lacks each; a board whose image was never released tells nothing (KEHOACH 10.17). */
  async objects(): Promise<ObjectChoicesView> {
    const where: Prisma.DeviceWhereInput = { status: "ACTIVE", ...withFeature("camera") };
    const [known, running, labels] = [
      await visionClasses(this.db),
      await this.db.device.groupBy({ by: ["visionVersion"], where, _count: { _all: true } }),
      await classLabels(this.db),
    ];
    const images: { classes: Set<string>; boards: number; named: string[] }[] = [];
    for (const { visionVersion, _count } of running) {
      const classes = known.get(visionVersion ?? "");
      if (classes) {
        const boards = await this.db.device.findMany({
          where: { ...where, visionVersion },
          orderBy: { deviceId: "asc" },
          take: BOARDS_NAMED,
          select: { deviceId: true, name: true },
        });
        images.push({ classes, boards: _count._all, named: boards.map((one) => one.name ?? one.deviceId) });
      }
    }
    const every = new Set([...known.values()].flatMap((classes) => [...classes]));
    const rows = [...every].map((name) => {
      const lacking = images.filter((one) => !one.classes.has(name));
      return {
        name,
        label: labels.get(name) ?? name,
        missing: lacking.reduce((sum, one) => sum + one.boards, 0),
        missingOn: lacking.flatMap((one) => one.named).slice(0, BOARDS_NAMED),
      };
    });
    return { rows: rows.sort((a, b) => a.label.localeCompare(b.label, "vi") || a.name.localeCompare(b.name)) };
  }

  /** What one board was last sent, for its page: the phrases to say, what its model cannot see, the clips it holds. */
  async onBoard(deviceId: string, viewer: Viewer): Promise<BoardActivitiesView> {
    const device = await this.db.device.findUnique({
      where: { deviceId },
      select: { activitiesVersion: true, activitiesSentAt: true, activitiesRefusal: true, visionVersion: true, snapshot: { select: { heartbeat: true } } },
    });
    const sent = device?.activitiesVersion
      ? await this.db.activitySend.findUnique({
          where: { deviceId_version: { deviceId, version: device.activitiesVersion } },
          select: { set: true, rules: true },
        })
      : null;
    const [set, rules] = [sent?.set as unknown as ActivitySetPayload | undefined, sent?.rules as unknown as SentRules | undefined];
    const [classes, labels] = [(await visionClasses(this.db)).get(device?.visionVersion ?? ""), await classLabels(this.db)];
    return {
      rows: (set?.activities ?? []).map((one) => ({
        key: one.id,
        name: rules?.[one.id]?.name ?? one.text,
        phrase: one.text,
        actions: one.actions.map((action) => action.kind),
      })),
      sentAt: device?.activitiesSentAt?.toISOString() ?? null,
      refusal: viewer.role === "USER" ? null : (device?.activitiesRefusal ?? null),
      unknown: classes ? (set?.names ?? []).filter((name) => !classes.has(name)).map((name) => labels.get(name) ?? name) : [],
      clips: clipsHeld(device?.snapshot?.heartbeat),
    };
  }

  /** Every line the boards of one command set speak within a piece of work. */
  async linesIn(setId: string): Promise<string[]> {
    const [activities, labels, shared] = [await activitiesIn(this.db, setId), await classLabels(this.db), await sharedLines(this.db)];
    return [...new Set([...activities.flatMap((one) => this.said(one, labels)), ...Object.values(shared)])];
  }

  /** The activity_set of one command set as its boards are sent it now. */
  async currentOf(setId: string): Promise<CurrentSet> {
    const activities = await activitiesIn(this.db, setId);
    const [labels, shared] = [await classLabels(this.db), await sharedLines(this.db)];
    const clips = await this.voices.ready(await this.linesIn(setId));
    // Dropped undefined clips read the same from a fresh set and from one kept as JSON.
    const set = JSON.parse(JSON.stringify(boardSet(activities, labels, shared, clips))) as BoardSet;
    return { set, digest: digestOf(set), sent: Object.fromEntries(activities.map((one) => [one.key, { name: one.name, rule: ruleOf(one) }])) };
  }

  /** Send a set's kinds of work to a board that guides journals; a board that holds none and is to hold none is left be.
   *  @return whether the board was sent anything */
  async push(target: ActivityTarget, current: CurrentSet, actorId: string | null): Promise<boolean> {
    const { deviceId, activitiesVersion, activitiesDigest } = target;
    const bare = current.set.activities.length === 0 && (activitiesVersion === null || activitiesDigest === current.digest);
    if (bare || !featuresOf(target).includes("activities")) {
      return false;
    }
    const payload: ActivitySetPayload = { version: nextVersion(Date.now(), activitiesVersion, VERSION_MAX), ...current.set };
    await this.mqtt.send("activities", deviceId, payload);
    await this.db.$transaction([
      this.db.activitySend.create({
        data: {
          deviceId,
          version: payload.version,
          set: payload as unknown as Prisma.InputJsonObject,
          rules: current.sent as unknown as Prisma.InputJsonObject,
          sentById: actorId,
        },
      }),
      this.db.device.update({
        where: { deviceId },
        data: { activitiesVersion: payload.version, activitiesSentAt: new Date(), activitiesRefusal: null, activitiesDigest: current.digest },
      }),
    ]);
    return true;
  }

  /** Refuse more kinds of work, or more objects between them, than one activity_set holds.
   *  @throws ConflictException ACTIVITY_TOO_MANY or ACTIVITY_OBJECTS_TOO_MANY */
  fits(activities: WholeActivity[]): void {
    if (activities.length > ACTIVITIES_MAX) {
      throw new ConflictException("ACTIVITY_TOO_MANY");
    }
    if (objectsOf(activities).length > OBJECTS_MAX) {
      throw new ConflictException("ACTIVITY_OBJECTS_TOO_MANY");
    }
  }

  // The sets a kind of work is in from now on, each checked as it would then stand, and each read as edited, so the boards
  // that use it show as behind.
  private async putIn(tx: Prisma.TransactionClient, activityId: string, setIds: string[]): Promise<void> {
    if ((await tx.commandSet.count({ where: { id: { in: setIds }, kind: "ACTIVITIES" } })) !== setIds.length) {
      throw new BadRequestException("SET_MIXED");
    }
    const was = await tx.commandSetActivity.findMany({ where: { activityId }, select: { setId: true } });
    await tx.commandSetActivity.deleteMany({ where: { activityId, setId: { notIn: setIds } } });
    await tx.commandSetActivity.createMany({ data: setIds.map((setId) => ({ setId, activityId })), skipDuplicates: true });
    for (const setId of setIds) {
      this.fits(await activitiesIn(tx, setId));
    }
    const touched = [...new Set([...was.map((one) => one.setId), ...setIds])];
    await tx.commandSet.updateMany({ where: { id: { in: touched } }, data: { updatedAt: new Date() } });
  }

  private async known(objects: string[]): Promise<void> {
    if (objects.length === 0) {
      return;
    }
    const names = new Set((await this.objects()).rows.map((one) => one.name));
    const strange = objects.filter((name) => !names.has(name));
    if (strange.length > 0) {
      throw new BadRequestException({ message: "ACTIVITY_OBJECT_UNKNOWN", fields: strange });
    }
  }

  // Names, phrases and keys are each one activity's own, and a key is never one of the words a running entry listens for.
  private async unique(names: { key?: string; name?: string; phrase?: string }, except: string | null): Promise<void> {
    const reserved = (JOURNAL_WORD_IDS as readonly string[]).includes(names.key ?? "");
    const others = await this.db.activity.findMany({ where: except ? { NOT: { id: except } } : {}, select: { key: true, name: true, phrase: true } });
    if (reserved || others.some((one) => one.key === names.key || one.name.toLowerCase() === names.name?.toLowerCase())) {
      throw new ConflictException("ACTIVITY_NAME_TAKEN");
    }
    if (others.some((one) => one.phrase === names.phrase)) {
      throw new ConflictException("ACTIVITY_PHRASE_TAKEN");
    }
  }

  private async held(id: string): Promise<Held> {
    const row = await this.db.activity.findUnique({ where: { id }, include: WHOLE });
    if (!row) {
      throw new NotFoundException("ACTIVITY_NOT_FOUND");
    }
    return row;
  }

  private said(row: WholeActivity, labels: ReadonlyMap<string, string>): string[] {
    const lines = linesOf(row, labels);
    const all = [lines.open, lines.done, ...lines.actions.flatMap((action) => [action.ask, action.missing])];
    return all.filter((line): line is string => line !== null);
  }

  private viewOf(row: Held, labels: ReadonlyMap<string, string>, standings: ReadonlyMap<string, VoiceStandingView>): ActivityView {
    const lines = linesOf(row, labels);
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      phrase: row.phrase,
      sets: row.sets.map((one) => one.set),
      sayOpen: row.sayOpen,
      sayDone: row.sayDone,
      open: spokenBy(standings, lines.open),
      done: spokenBy(standings, lines.done),
      actions: row.actions.map((action, at) => {
        const { ask, missing } = lines.actions[at];
        return {
          kind: action.kind,
          objects: action.objects.map((name) => ({ name, label: labels.get(name) ?? name })),
          checks: action.checks as PhotoCheck[],
          skipAfter: action.skipAfter,
          sayAsk: action.sayAsk,
          sayMissing: action.sayMissing,
          ask: spokenBy(standings, ask),
          missing: missing === null ? null : spokenBy(standings, missing),
        };
      }),
      entries: row._count.entries,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

function clipsHeld(heartbeat: Prisma.JsonValue | undefined): ClipCountView | null {
  return (heartbeat as unknown as HeartbeatPayload | null | undefined)?.clips ?? null;
}

// Two people naming the same work at once: the database keeps the first.
function taken(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    throw new ConflictException("ACTIVITY_NAME_TAKEN");
  }
  throw error;
}
