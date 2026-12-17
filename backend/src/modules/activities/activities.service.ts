import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { activitySetSchema, type ActivitySetPayload } from "../../common/generated/activity_set.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import { JOURNAL_LINES, JOURNAL_WORD_IDS, type JournalLineKey } from "../../common/generated/journal.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import type { SentRules } from "../captures/entries.js";
import { nextVersion, normalised } from "../commands/command-rules.js";
import { DevicesService } from "../devices/devices.service.js";
import { featuresOf, withFeature } from "../devices/features.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import type { ReleaseContents } from "../releases/release-image.js";
import type { VoiceStandingView } from "../voices/dto/voice.dto.js";
import { VOICE_READY, VoicesService } from "../voices/voices.service.js";
import {
  classLabels,
  enabledActivities,
  lineFault,
  linesOf,
  sharedLines,
  spokenLine,
  wantedLines,
  type WholeActivity,
} from "./activity-lines.js";
import { boardSet, clashOf, keyOf, marksOf, objectsOf, ruleOf, type BoardSet, type PhotoCheck } from "./activity-set.js";
import type {
  ActivitiesSentView,
  ActivityActionDto,
  ActivityBoardView,
  ActivityLineDto,
  ActivityListView,
  ActivityOptionsView,
  ActivityView,
  BoardActivitiesView,
  ClipCountView,
  CreateActivityDto,
  ListActivityBoardsDto,
  ObjectChoicesView,
  SaveSharedLinesDto,
  SharedLinesView,
  SpokenLineView,
  UpdateActivityDto,
} from "./dto/activity.dto.js";

const SHAPE = activitySetSchema.shape;
const VERSION_MAX = SHAPE.version.maxValue ?? Number.MAX_SAFE_INTEGER;
// What one set may hold, by the contract; commands and activity phrases share the words a board listens for (KEHOACH 3.22).
const ENABLED_MAX = 12;
const OBJECTS_MAX = 16;
const PHRASES_MAX = 64;
// Kinds of work are named by people one by one: past this the page is not a list any more.
const ROWS_MAX = 60;
const BOARDS_NAMED = 5;

const WHOLE = { actions: { orderBy: { position: "asc" } }, _count: { select: { entries: true } } } as const satisfies Prisma.ActivityInclude;
type Held = WholeActivity & { _count: { entries: number } };

const TARGET = {
  deviceId: true,
  name: true,
  online: true,
  board: true,
  features: true,
  visionVersion: true,
  activitiesVersion: true,
  activitiesSentAt: true,
  activitiesRefusal: true,
  activitiesDigest: true,
  commandSet: { select: { items: { select: { commandId: true, text: true } } } },
  snapshot: { select: { heartbeat: true } },
} as const satisfies Prisma.DeviceSelect;
type Target = Prisma.DeviceGetPayload<{ select: typeof TARGET }>;

/** The set of this moment, its marks, and the names and rules it was built from. */
interface Current {
  set: BoardSet;
  digest: string;
  rules: string;
  sent: SentRules;
}

function clipsHeld(heartbeat: Prisma.JsonValue | undefined): ClipCountView | null {
  return (heartbeat as unknown as HeartbeatPayload | null | undefined)?.clips ?? null;
}

/** The say… fields of a body as they are kept: in spoken form, null for the template, left out when the body says nothing.
 *  @throws BadRequestException LINE_CHARS or LINE_LONG naming the fields */
function worded<K extends string>(body: Partial<Record<K, string | null>>, keys: readonly K[], at = ""): Partial<Record<K, string | null>> {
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

/** The kinds of work, the lines they speak, and the set built from them on its way to boards (KEHOACH 10.17). */
@Injectable()
export class ActivitiesService {
  private readonly log = new Logger(ActivitiesService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly mqtt: MqttService,
    private readonly devices: DevicesService,
    private readonly voices: VoicesService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<ActivityListView> {
    const rows = await this.db.activity.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: WHOLE });
    const [labels, wanted, current] = [await classLabels(this.db), await wantedLines(this.db), await this.current()];
    const standings = await this.voices.standings([...new Set([...wanted, ...rows.flatMap((row) => this.said(row, labels))])]);
    const states = wanted.map((line) => standings.get(line)?.state);
    return {
      rows: rows.map((row) => this.viewOf(row, labels, standings)),
      voice: {
        on: this.voices.workerOn,
        waiting: states.filter((state) => state === "QUEUED" || state === "MAKING").length,
        failed: states.filter((state) => state === "FAILED").length,
      },
      behind: await this.db.device.count({ where: this.behind(current), take: COUNT_CEILING }),
    };
  }

  async get(id: string): Promise<ActivityView> {
    const [row, labels] = [await this.held(id), await classLabels(this.db)];
    return this.viewOf(row, labels, await this.voices.standings(this.said(row, labels)));
  }

  /** The enabled kinds of work and what their pictures show, for every role: a filter's choices and a hint when assigning. */
  async options(): Promise<ActivityOptionsView> {
    const rows = await enabledActivities(this.db);
    return { rows: rows.map((row) => ({ id: row.id, key: row.key, name: row.name, objects: objectsOf([row]) })) };
  }

  async create(body: CreateActivityDto, viewer: Viewer): Promise<ActivityView> {
    const name = body.name.trim();
    const key = keyOf(name);
    if (key === "") {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["name"] });
    }
    const data = { name, phrase: normalised(body.phrase), enabled: body.enabled ?? true, ...this.lines(body) };
    const actions = actionsOf(body.actions);
    if ((await this.db.activity.count()) >= ROWS_MAX) {
      throw new ConflictException("ACTIVITY_TOO_MANY");
    }
    await this.fits({ enabled: data.enabled, actions });
    const made = await this.unique({ key, ...data }, null, () =>
      this.db.activity.create({ data: { key, ...data, actions: { createMany: { data: actions } } } }),
    );
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.ACTIVITY_CREATE,
      subject: AUDIT_SUBJECTS.ACTIVITY,
      subjectId: made.id,
      meta: { name, key, phrase: data.phrase, actions: actions.length },
    });
    return this.get(made.id);
  }

  async update(id: string, body: UpdateActivityDto, viewer: Viewer): Promise<ActivityView> {
    const before = await this.held(id);
    const patch = {
      name: body.name?.trim(),
      phrase: body.phrase === undefined ? undefined : normalised(body.phrase),
      enabled: body.enabled,
      ...this.lines(body),
    };
    const actions = body.actions && actionsOf(body.actions);
    await this.fits({ enabled: patch.enabled ?? before.enabled, actions: actions ?? before.actions }, before);
    await this.unique({ ...patch }, id, () =>
      this.db.$transaction(async (tx) => {
        if (actions) {
          await tx.activityAction.deleteMany({ where: { activityId: id } });
          await tx.activityAction.createMany({ data: actions.map((action) => ({ ...action, activityId: id })) });
        }
        return tx.activity.update({ where: { id }, data: { ...patch, updatedAt: new Date() } });
      }),
    );
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.ACTIVITY_UPDATE,
      subject: AUDIT_SUBJECTS.ACTIVITY,
      subjectId: id,
      meta: { ...trail(before, patch), ...(actions ? { actions: { from: before.actions.length, to: actions.length } } : {}) },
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

  /** Journal entries of the kind of work stay, with its name and rules of their own time. */
  async remove(id: string, viewer: Viewer): Promise<void> {
    const { name, key } = await this.held(id);
    await this.db.activity.delete({ where: { id } });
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
      rows: (Object.keys(JOURNAL_LINES) as JournalLineKey[]).map((key) => ({
        key,
        original: JOURNAL_LINES[key],
        ...this.spoken(lines[key], standings),
      })),
    };
  }

  async saveShared(body: SaveSharedLinesDto, viewer: Viewer): Promise<SharedLinesView> {
    const before = await sharedLines(this.db);
    const patch = body.lines.map(({ key, text }, at) => ({ key, text: worded({ text: text ?? null }, ["text"], `lines.${at}.`).text ?? null }));
    await this.db.$transaction(
      patch.map(({ key, text }) =>
        text === null || text === JOURNAL_LINES[key]
          ? this.db.journalLine.deleteMany({ where: { key } })
          : this.db.journalLine.upsert({ where: { key }, create: { key, text }, update: { text } }),
      ),
    );
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.ACTIVITY_LINES,
      subject: AUDIT_SUBJECTS.ACTIVITY,
      subjectId: "lines",
      meta: trail(before, Object.fromEntries(patch.map(({ key, text }) => [key, text ?? JOURNAL_LINES[key]]))),
    });
    return this.shared();
  }

  /** The classes the camera boards' vision images know, read from the releases they run; a board whose image was never
   *  released tells nothing (KEHOACH 10.17). */
  async objects(): Promise<ObjectChoicesView> {
    const where: Prisma.DeviceWhereInput = { status: "ACTIVE", ...withFeature("camera") };
    const [known, running, labels] = [
      await this.classes(),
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
    const every = new Set((images.length > 0 ? images.map((one) => one.classes) : [...known.values()]).flatMap((classes) => [...classes]));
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

  /** One page of the boards that guide journals, those behind first, with what keeps the set from each. */
  async boards(query: ListActivityBoardsDto): Promise<Page<ActivityBoardView>> {
    const [current, known, labels] = [await this.current(), await this.classes(), await classLabels(this.db)];
    const term = query.search?.trim();
    const named = term
      ? await this.db.$queryRaw<{ deviceId: string }[]>`
          SELECT "deviceId" FROM "Device" WHERE ${codeHas(Prisma.sql`"deviceId"`, term)} OR ${foldedHas(Prisma.sql`coalesce("name", '')`, term)}`
      : null;
    const where: Prisma.DeviceWhereInput = {
      AND: [{ status: "ACTIVE" }, withFeature("activities"), named ? { deviceId: { in: named.map((one) => one.deviceId) } } : {}],
    };
    const behind = await this.db.device.findMany({ where: { AND: [where, this.behind(current)] }, select: { deviceId: true } });
    const late = new Set(behind.map((one) => one.deviceId));
    const [first, found] = [
      await this.db.device.findMany({
        where,
        orderBy: [{ deviceId: "asc" }],
        select: { deviceId: true },
      }),
      await this.db.device.count({ where, take: COUNT_CEILING + 1 }),
    ];
    const order = [...first.filter((one) => late.has(one.deviceId)), ...first.filter((one) => !late.has(one.deviceId))];
    const ids = order.slice(query.skip, query.skip + query.take).map((one) => one.deviceId);
    const rows = await this.db.device.findMany({ where: { deviceId: { in: ids } }, select: TARGET });
    const byId = new Map(rows.map((row) => [row.deviceId, row]));
    return {
      rows: ids.flatMap((id) => byId.get(id) ?? []).map((row) => {
        const classes = known.get(row.visionVersion ?? "");
        return {
          deviceId: row.deviceId,
          name: row.name,
          online: row.online,
          sentAt: row.activitiesSentAt?.toISOString() ?? null,
          behind: late.has(row.deviceId),
          refusal: row.activitiesRefusal,
          clash: this.clash(row, current.set),
          unknown: classes ? current.set.names.filter((name) => !classes.has(name)).map((name) => labels.get(name) ?? name) : [],
          clips: clipsHeld(row.snapshot?.heartbeat),
        };
      }),
      ...countedTo(found),
    };
  }

  /** Send the set retained to each board named; one that cannot take it is left out and says why (KEHOACH 10.17). */
  async send(deviceIds: string[], viewer: Viewer): Promise<ActivitiesSentView> {
    const current = await this.current();
    const targets = await this.db.device.findMany({
      where: { deviceId: { in: deviceIds }, status: "ACTIVE" },
      orderBy: { deviceId: "asc" },
      select: TARGET,
    });
    const view: ActivitiesSentView = { sent: [], skipped: [] };
    for (const target of targets) {
      const reason = featuresOf(target).includes("activities") ? this.clash(target, current.set) : "FEATURE_MISSING";
      if (reason) {
        view.skipped.push({ deviceId: target.deviceId, reason });
        continue;
      }
      await this.push(target, current, viewer.userId);
      view.sent.push(target.deviceId);
    }
    return view;
  }

  /** Send the set to every board that guides journals and has an older one, or none. */
  async sendBehind(viewer: Viewer): Promise<ActivitiesSentView> {
    const behind = await this.db.device.findMany({ where: this.behind(await this.current()), select: { deviceId: true } });
    return this.send(
      behind.map((one) => one.deviceId),
      viewer,
    );
  }

  /** What one board was last sent, for its page: the names to say, and whether the web has changed since. */
  async onBoard(deviceId: string, viewer: Viewer): Promise<BoardActivitiesView> {
    const device = await this.db.device.findUnique({
      where: { deviceId },
      select: {
        activitiesVersion: true,
        activitiesSentAt: true,
        activitiesRefusal: true,
        activitiesDigest: true,
        snapshot: { select: { heartbeat: true } },
      },
    });
    const sent = device?.activitiesVersion
      ? await this.db.activitySend.findUnique({ where: { deviceId_version: { deviceId, version: device.activitiesVersion } }, select: { set: true, rules: true } })
      : null;
    const [set, rules] = [sent?.set as unknown as ActivitySetPayload | undefined, sent?.rules as unknown as SentRules | undefined];
    const current = await this.current();
    return {
      rows: (set?.activities ?? []).map((one) => ({
        key: one.id,
        name: rules?.[one.id]?.name ?? one.text,
        phrase: one.text,
        actions: one.actions.map((action) => action.kind),
      })),
      sentAt: device?.activitiesSentAt?.toISOString() ?? null,
      behind: device ? this.lags(device.activitiesDigest, current) : false,
      refusal: viewer.role === "USER" ? null : (device?.activitiesRefusal ?? null),
      clips: clipsHeld(device?.snapshot?.heartbeat),
    };
  }

  /** The last line of the set has its clip: boards already running these rules are sent the set again with it. */
  @OnEvent(VOICE_READY)
  async onVoice(): Promise<void> {
    if (!(await this.voices.settled())) {
      return;
    }
    const current = await this.current();
    const targets = await this.db.device.findMany({
      where: { AND: [this.behind(current), { activitiesRules: current.rules }] },
      select: TARGET,
    });
    for (const target of targets.filter((one) => this.clash(one, current.set) === null)) {
      await this.push(target, current, null);
    }
    if (targets.length > 0) {
      this.log.log(`voices ready: set sent again to ${targets.length} boards`);
    }
  }

  private async push(target: Pick<Target, "deviceId" | "activitiesVersion">, current: Current, actorId: string | null): Promise<void> {
    const { deviceId } = target;
    const payload: ActivitySetPayload = { version: nextVersion(Date.now(), target.activitiesVersion, VERSION_MAX), ...current.set };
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
        data: {
          activitiesVersion: payload.version,
          activitiesSentAt: new Date(),
          activitiesRefusal: null,
          activitiesDigest: current.digest,
          activitiesRules: current.rules,
        },
      }),
    ]);
    await this.audit.record({
      actorId: actorId ?? undefined,
      action: AUDIT_ACTIONS.ACTIVITY_SEND,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
      meta: { version: payload.version, activities: payload.activities.length },
    });
    await this.devices.republish(deviceId);
  }

  private async current(): Promise<Current> {
    const activities = await enabledActivities(this.db);
    const [labels, shared, wanted] = [await classLabels(this.db), await sharedLines(this.db), await wantedLines(this.db)];
    // Dropped undefined clips read the same from a fresh set and from one kept as JSON.
    const set = JSON.parse(JSON.stringify(boardSet(activities, labels, shared, await this.voices.ready(wanted)))) as BoardSet;
    return { set, ...marksOf(set), sent: Object.fromEntries(activities.map((one) => [one.key, { name: one.name, rule: ruleOf(one) }])) };
  }

  // A board never sent anything is not behind a server without one kind of work.
  private lags(digest: string | null, current: Current): boolean {
    return digest !== current.digest && (digest !== null || current.set.activities.length > 0);
  }

  private behind(current: Current): Prisma.DeviceWhereInput {
    const never = current.set.activities.length > 0 ? [{ activitiesDigest: null }] : [];
    return { AND: [{ status: "ACTIVE" }, withFeature("activities"), { OR: [...never, { activitiesDigest: { not: current.digest } }] }] };
  }

  private clash(device: Pick<Target, "commandSet">, set: BoardSet): string | null {
    return clashOf(set, device.commandSet?.items ?? [], PHRASES_MAX);
  }

  private async classes(): Promise<Map<string, Set<string>>> {
    const releases = await this.db.release.findMany({ where: { kind: "VISION" }, select: { version: true, contents: true } });
    return new Map(releases.map((one) => [one.version, new Set((one.contents as unknown as ReleaseContents).vision?.classes ?? [])]));
  }

  private lines(body: UpdateActivityDto): Partial<Record<"sayOpen" | "sayDone", string | null>> {
    return worded(body, ["sayOpen", "sayDone"]);
  }

  // Whether the enabled activities would still make one set, and every object asked for is one some board can find.
  private async fits(next: { enabled: boolean; actions: { objects: string[] }[] }, before?: Held): Promise<void> {
    const asked = objectsOf([next]);
    const fresh = asked.filter((name) => !before || !objectsOf([before]).includes(name));
    if (fresh.length > 0) {
      const known = new Set((await this.objects()).rows.map((one) => one.name));
      const strange = fresh.filter((name) => !known.has(name));
      if (strange.length > 0) {
        throw new BadRequestException({ message: "ACTIVITY_OBJECT_UNKNOWN", fields: strange });
      }
    }
    if (!next.enabled) {
      return;
    }
    const others = (await enabledActivities(this.db)).filter((one) => one.id !== before?.id);
    if (others.length >= ENABLED_MAX) {
      throw new ConflictException("ACTIVITY_TOO_MANY");
    }
    if (objectsOf([...others, next]).length > OBJECTS_MAX) {
      throw new ConflictException("ACTIVITY_OBJECTS_TOO_MANY");
    }
  }

  // Names, phrases and keys are each one activity's own, and a key is never one of the words a running entry listens for.
  private async unique<T>(names: { key?: string; name?: string; phrase?: string }, except: string | null, write: () => Promise<T>): Promise<T> {
    const reserved = (JOURNAL_WORD_IDS as readonly string[]).includes(names.key ?? "");
    const others = await this.db.activity.findMany({ where: except ? { NOT: { id: except } } : {}, select: { key: true, name: true, phrase: true } });
    if (reserved || others.some((one) => one.key === names.key || one.name.toLowerCase() === names.name?.toLowerCase())) {
      throw new ConflictException("ACTIVITY_NAME_TAKEN");
    }
    if (others.some((one) => one.phrase === names.phrase)) {
      throw new ConflictException("ACTIVITY_PHRASE_TAKEN");
    }
    try {
      return await write();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("ACTIVITY_NAME_TAKEN");
      }
      throw error;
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

  private spoken(text: string, standings: ReadonlyMap<string, VoiceStandingView>): SpokenLineView {
    return { text, voice: standings.get(text) ?? { id: null, state: "QUEUED", seconds: null, link: null, error: null } };
  }

  private viewOf(row: Held, labels: ReadonlyMap<string, string>, standings: ReadonlyMap<string, VoiceStandingView>): ActivityView {
    const lines = linesOf(row, labels);
    const spoken = (text: string): SpokenLineView => this.spoken(text, standings);
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      phrase: row.phrase,
      enabled: row.enabled,
      sayOpen: row.sayOpen,
      sayDone: row.sayDone,
      open: spoken(lines.open),
      done: spoken(lines.done),
      actions: row.actions.map((action, at) => {
        const { ask, missing } = lines.actions[at];
        return {
          kind: action.kind,
          objects: action.objects.map((name) => ({ name, label: labels.get(name) ?? name })),
          checks: action.checks as PhotoCheck[],
          skipAfter: action.skipAfter,
          sayAsk: action.sayAsk,
          sayMissing: action.sayMissing,
          ask: spoken(ask),
          missing: missing === null ? null : spoken(missing),
        };
      }),
      entries: row._count.entries,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
