import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { Prisma, type CommandSet, type CommandSetItem, type CommandSetKind } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { commandSetSchema, type CommandSetPayload } from "../../common/generated/command_set.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import { JOURNAL_OTHER_KEY } from "../../common/generated/journal.js";
import { foldedHas, PrismaService } from "../../database/prisma.service.js";
import { ActivitiesService, ACTIVITY_TARGET, spokenBy, worded, type ActivityTarget, type CurrentSet } from "../activities/activities.service.js";
import { activitiesIn, classLabels, replyOf, visionClasses, type WholeActivity } from "../activities/activity-lines.js";
import { emptiedWorks, objectsOf, picturesOf } from "../activities/activity-set.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { DevicesService } from "../devices/devices.service.js";
import { featuresOf } from "../devices/features.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { PhrasesService } from "../phrases/phrases.service.js";
import { VOICE_READY, VoicesService } from "../voices/voices.service.js";
import { lacks, nextVersion, repeatedFields, setStateOf } from "./command-rules.js";
import type {
  CommandItemDto,
  CommandSetDeviceView,
  CommandSetListRowView,
  CommandSetRowView,
  CommandSetView,
  CreateCommandSetDto,
  ListCommandSetsDto,
  ReplyDto,
  ReplySetsView,
  SentView,
  SetCheckView,
  UpdateCommandSetDto,
} from "./dto/command-set.dto.js";

const VERSION_MAX = commandSetSchema.shape.version.maxValue ?? Number.MAX_SAFE_INTEGER;
// The set page names a few boards; the device list filtered by the set holds them all.
const DEVICES_SHOWN = 5;
// A row of the list tells a set by its first phrases and the first boards that use it.
const PHRASES_SHOWN = 6;
const BOARDS_SHOWN = 2;
// A line worded back to one already spoken, or a broker back up, frees a held send without any clip coming in.
const QUEUE_LOOK_MS = 15_000;

type Held = CommandSet & { items: CommandSetItem[]; _count: { devices: number; activities: number } };
const HELD = {
  items: { orderBy: { position: "asc" } },
  _count: { select: { devices: true, activities: true } },
} as const satisfies Prisma.CommandSetInclude;
const TARGET = { ...ACTIVITY_TARGET, commandsVersion: true, commandsClips: true, visionVersion: true } as const satisfies Prisma.DeviceSelect;
type Target = Prisma.DeviceGetPayload<{ select: typeof TARGET }>;

/** What fills a set: commands, or kinds of work. */
interface Contents {
  items: Prisma.CommandSetItemCreateWithoutSetInput[];
  activities: WholeActivity[];
}

/** What the boards of one set are sent now: its commands with the clips of their replies, and its kinds of work. */
interface Parcel {
  commands: CommandSetPayload["commands"];
  clips: string[];
  activities: CurrentSet;
}

function itemsOf(commands: CommandItemDto[]): Prisma.CommandSetItemCreateWithoutSetInput[] {
  return commands.map((one, position) => ({
    position,
    commandId: one.id,
    text: one.text.trim(),
    response: one.response ?? null,
    ...worded(one, ["reply"], `commands.${position}.`),
  }));
}

/** The command sets boards listen by (KEHOACH 10.6, 10.17), one to a board: commands done at once or kinds of work guided,
 *  with the voice clips of either. */
@Injectable()
export class CommandsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(CommandsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: PrismaService,
    private readonly mqtt: MqttService,
    private readonly devices: DevicesService,
    private readonly activities: ActivitiesService,
    private readonly voices: VoicesService,
    private readonly phrases: PhrasesService,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.look(), QUEUE_LOOK_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  private async look(): Promise<void> {
    if (!this.mqtt.connected) {
      return;
    }
    await this.sendQueued().catch((error: Error) => this.log.warn(`held sets not sent: ${error.message}`));
  }

  async list(query: ListCommandSetsDto): Promise<Page<CommandSetListRowView>> {
    const term = query.search?.trim();
    const named = term
      ? (await this.db.$queryRaw<{ id: string }[]>`SELECT "id" FROM "CommandSet" WHERE ${foldedHas(Prisma.sql`"name"`, term)}`).map(
          (one) => one.id,
        )
      : null;
    const where: Prisma.CommandSetWhereInput = named ? { id: { in: named } } : {};
    const [sets, found] = await Promise.all([
      this.db.commandSet.findMany({
        where,
        orderBy: [{ name: "asc" }, { id: "asc" }],
        skip: query.skip,
        take: query.take,
        include: {
          ...HELD,
          activities: { select: { activity: { select: { phrase: true } } }, orderBy: { activity: { createdAt: "asc" } }, take: PHRASES_SHOWN },
          devices: { select: { deviceId: true, name: true }, orderBy: { deviceId: "asc" }, take: BOARDS_SHOWN },
        },
      }),
      this.db.commandSet.count({ where, take: COUNT_CEILING + 1 }),
    ]);
    const behind = await this.behindCounts(sets);
    const rows = sets.map((set) => ({
      ...this.rowOf(set, behind.get(set.id) ?? 0),
      phrases: [...set.activities.map((one) => one.activity.phrase), ...set.items.map((one) => one.text)].slice(0, PHRASES_SHOWN),
      boards: set.devices,
    }));
    return { rows, ...countedTo(found) };
  }

  async get(id: string): Promise<CommandSetView> {
    const set = await this.held(id);
    const devices = await this.db.device.findMany({
      where: { commandSetId: id },
      orderBy: [{ commandsSentAt: "asc" }, { deviceId: "asc" }],
      take: DEVICES_SHOWN,
      select: {
        deviceId: true,
        name: true,
        online: true,
        commandsSentAt: true,
        commandsVersion: true,
        commandsRefusal: true,
        activitiesVersion: true,
        activitiesRefusal: true,
        setQueuedAt: true,
        features: true,
        snapshot: { select: { heartbeat: true } },
      },
    });
    const behind = await this.behindCounts([set]);
    const [activities, replies] = [await activitiesIn(this.db, id), set.items.map(replyOf)];
    const standings = await this.voices.standings(replies.filter((line): line is string => line !== null));
    return {
      ...this.rowOf(set, behind.get(id) ?? 0),
      commands: set.items.map((one, at) => {
        const line = replies[at];
        return { id: one.commandId, text: one.text, response: one.response, reply: line === null ? null : spokenBy(standings, line), ownReply: one.reply !== null };
      }),
      activities: activities.map((one) => ({
        id: one.id,
        key: one.key,
        name: one.name,
        phrase: one.phrase,
        actions: one.actions.map((action) => action.kind),
      })),
      devices: devices.map((one): CommandSetDeviceView => {
        const heartbeat = (one.snapshot?.heartbeat as unknown as HeartbeatPayload | null | undefined) ?? null;
        return {
          deviceId: one.deviceId,
          name: one.name,
          online: one.online,
          state: setStateOf(one, set, heartbeat),
          clips: heartbeat?.clips ?? null,
          commandsRefusal: one.commandsRefusal ?? one.activitiesRefusal,
        };
      }),
    };
  }

  async create(body: CreateCommandSetDto, viewer: Viewer): Promise<CommandSetView> {
    const kind = body.kind ?? "COMMANDS";
    const held = await this.checked(kind, body.commands ?? [], body.activityIds ?? []);
    const set = await this.named(() =>
      this.db.commandSet.create({
        data: {
          name: body.name.trim(),
          kind,
          note: body.note?.trim() || null,
          items: { create: held.items },
          activities: { create: held.activities.map((one) => ({ activityId: one.id })) },
        },
      }),
    );
    await this.phrases.follow();
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.COMMAND_SET_CREATE,
      subject: AUDIT_SUBJECTS.COMMAND_SET,
      subjectId: set.id,
      meta: { name: set.name, kind, commands: held.items.length, activities: held.activities.length },
    });
    return this.get(set.id);
  }

  async update(id: string, body: UpdateCommandSetDto, viewer: Viewer): Promise<CommandSetView> {
    const before = await this.held(id);
    const refilled = body.commands !== undefined || body.activityIds !== undefined;
    const held = refilled ? await this.checked(before.kind, body.commands ?? [], body.activityIds ?? []) : null;
    const patch = { name: body.name?.trim(), note: body.note === null ? null : body.note?.trim() };
    await this.named(() =>
      this.db.$transaction(async (tx) => {
        if (held) {
          await tx.commandSetItem.deleteMany({ where: { setId: id } });
          await tx.commandSetItem.createMany({ data: held.items.map((one) => ({ ...one, setId: id })) });
          await tx.commandSetActivity.deleteMany({ where: { setId: id } });
          await tx.commandSetActivity.createMany({ data: held.activities.map((one) => ({ setId: id, activityId: one.id })) });
        }
        // The time its contents were last edited: a new name leaves no board behind, new lines alone do.
        return tx.commandSet.update({ where: { id }, data: { ...patch, updatedAt: held ? new Date() : before.updatedAt } });
      }),
    );
    await this.phrases.follow();
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.COMMAND_SET_UPDATE,
      subject: AUDIT_SUBJECTS.COMMAND_SET,
      subjectId: id,
      meta: {
        ...trail(before, patch),
        ...(body.commands ? { commands: { from: before.items.length, to: body.commands.length } } : {}),
        ...(body.activityIds && held ? { activities: { from: before._count.activities, to: held.activities.length } } : {}),
      },
    });
    return this.get(id);
  }

  async remove(id: string, viewer: Viewer): Promise<void> {
    const set = await this.held(id);
    // A running vision switch moves its board here at its last step (KEHOACH 10.10).
    if (set._count.devices > 0 || (await this.db.visionSwitch.count({ where: { targetId: id, step: { in: ["SET", "OTA", "PRUNE"] } } })) > 0) {
      throw new ConflictException("COMMAND_SET_IN_USE");
    }
    await this.db.commandSet.delete({ where: { id } });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.COMMAND_SET_DELETE,
      subject: AUDIT_SUBJECTS.COMMAND_SET,
      subjectId: id,
      meta: { name: set.name },
    });
  }

  /** Every command some board answers aloud, by the set it is in, with where its reply's clip stands (KEHOACH 10.17). */
  async replies(): Promise<ReplySetsView> {
    const sets = await this.db.commandSet.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }], include: { items: { orderBy: { position: "asc" } } } });
    const lines = sets.flatMap((set) => set.items.map(replyOf)).filter((line): line is string => line !== null);
    const standings = await this.voices.standings([...new Set(lines)]);
    const rows = sets.map((set) => ({
      id: set.id,
      name: set.name,
      lines: set.items.flatMap((item) => {
        const line = replyOf(item);
        return line === null ? [] : [{ commandId: item.commandId, command: item.text, own: item.reply !== null, ...spokenBy(standings, line) }];
      }),
    }));
    return { rows: rows.filter((set) => set.lines.length > 0) };
  }

  /** Word what a board answers to one command; null leaves it what its response id stands for. */
  async setReply(id: string, body: ReplyDto, viewer: Viewer): Promise<CommandSetView> {
    const set = await this.held(id);
    if (!set.items.some((one) => one.commandId === body.commandId)) {
      throw new NotFoundException("COMMAND_NOT_FOUND");
    }
    const reply = worded({ reply: body.text ?? null }, ["reply"]).reply ?? null;
    await this.db.$transaction([
      this.db.commandSetItem.updateMany({ where: { setId: id, commandId: body.commandId }, data: { reply } }),
      this.db.commandSet.update({ where: { id }, data: { updatedAt: new Date() } }),
    ]);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.COMMAND_SET_UPDATE,
      subject: AUDIT_SUBJECTS.COMMAND_SET,
      subjectId: id,
      meta: { command: body.commandId, reply },
    });
    return this.get(id);
  }

  /** What stands between boards and this set, asked before it is sent (KEHOACH 10.17): firmware that cannot guide, a model
   *  that does not know an object, no card for the voice, lines the send would wait for. */
  async check(id: string, deviceIds: string[]): Promise<SetCheckView> {
    const set = await this.held(id);
    const [activities, labels, classes] = [await activitiesIn(this.db, id), await classLabels(this.db), await visionClasses(this.db)];
    const boards = await this.db.device.findMany({
      where: { deviceId: { in: deviceIds }, status: "ACTIVE" },
      orderBy: { deviceId: "asc" },
      select: { deviceId: true, name: true, online: true, chip: true, board: true, features: true, visionVersion: true, snapshot: { select: { heartbeat: true } } },
    });
    const asked = objectsOf(activities);
    const pictures = picturesOf(activities);
    const releases = await this.db.release.findMany({ where: { kind: "VISION" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, version: true, chip: true, board: true } });
    const guides = set.kind === "ACTIVITIES";
    const { waiting, failed } = await this.voices.unspoken(await this.linesOf(set));
    return {
      waiting: waiting.length,
      failed,
      voiceOn: this.voices.workerOn,
      rows: boards.map((one) => {
        const known = classes.get(one.visionVersion ?? "");
        const strange = known ? asked.filter((name) => !known.has(name)) : [];
        const emptied = known ? emptiedWorks(pictures, known) : [];
        const better = releases.find(
          (release) => release.chip === one.chip && release.board === one.board && asked.every((name) => classes.get(release.version)?.has(name)),
        );
        const heartbeat = one.snapshot?.heartbeat as unknown as HeartbeatPayload | null | undefined;
        return {
          deviceId: one.deviceId,
          name: one.name,
          online: one.online,
          ready: !guides || featuresOf(one).includes("activities"),
          unknown: strange.map((name) => ({
            name,
            label: labels.get(name) ?? name,
            activities: activities.filter((activity) => objectsOf([activity]).includes(name)).map((activity) => activity.name),
          })),
          emptied,
          release: strange.length > 0 && better ? { id: better.id, version: better.version } : null,
          card: heartbeat?.sd?.mounted ?? null,
        };
      }),
    };
  }

  /** Send the set whole to each board, in place of the one it had: at once when every line of it has its clip, else once the
   *  last one is spoken, so no board is left with half a voice (KEHOACH 10.17). A board that holds any kind of work listens
   *  for those alone, so a set of commands also empties what it held of them. models: the vision image a board has just said
   *  it runs, ahead of its row. */
  async send(id: string, deviceIds: string[], viewer: { userId: string | null }, models: ReadonlyMap<string, string> = new Map()): Promise<SentView> {
    const set = await this.held(id);
    if (set.items.length + set._count.activities === 0) {
      throw new ConflictException("SET_EMPTY");
    }
    const boards = await this.db.device.findMany({ where: { deviceId: { in: deviceIds }, status: "ACTIVE" }, select: TARGET, orderBy: { deviceId: "asc" } });
    // A board that cannot guide a journal would be left hearing nothing at all, and one whose model knows none of a
    // picture's objects would take any picture for it (KEHOACH 3.22).
    const emptying = await this.emptying(set);
    const runs = (one: Target) => ({ visionVersion: models.get(one.deviceId) ?? one.visionVersion });
    const refusal = (one: Target) =>
      set.kind === "ACTIVITIES" && !featuresOf(one).includes("activities") ? "FEATURE_MISSING" : emptying(runs(one)) ? "SET_LACKS_OBJECTS" : null;
    const able = boards.filter((one) => refusal(one) === null);
    const ids = able.map((one) => one.deviceId);
    const skipped = boards.flatMap((one) => {
      const reason = refusal(one);
      return reason ? [{ deviceId: one.deviceId, reason }] : [];
    });
    const { waiting, failed } = await this.voices.unspoken(await this.linesOf(set));
    if (waiting.length + failed.length > 0) {
      await this.db.device.updateMany({ where: { deviceId: { in: ids } }, data: { commandSetId: id, setQueuedAt: new Date(), setQueuedById: viewer.userId } });
      await Promise.all(ids.map((deviceId) => this.devices.republish(deviceId)));
      return { sent: [], waiting: ids, skipped };
    }
    const parcel = await this.parcelOf(set);
    for (const target of able) {
      await this.deliver(set, parcel, target, viewer.userId);
    }
    return { sent: ids, waiting: [], skipped };
  }

  // Whether a board's model would leave a picture of this set with no object it knows; a model no release shipped is let be.
  private async emptying(set: Held): Promise<(board: Pick<Target, "visionVersion">) => boolean> {
    if (set.kind !== "ACTIVITIES") {
      return () => false;
    }
    const [pictures, classes] = [picturesOf(await activitiesIn(this.db, set.id)), await visionClasses(this.db)];
    return (board) => {
      const known = classes.get(board.visionVersion ?? "");
      return known !== undefined && emptiedWorks(pictures, known).length > 0;
    };
  }

  private async deliver(set: Held, parcel: Parcel, target: Target, actorId: string | null): Promise<void> {
    const { deviceId } = target;
    if (set.kind === "COMMANDS") {
      await this.sendCommands(target, parcel);
    }
    await this.activities.push(target, parcel.activities, actorId);
    await this.db.device.update({ where: { deviceId }, data: { commandSetId: set.id, commandsSentAt: new Date(), setQueuedAt: null, setQueuedById: null } });
    await this.audit.record({
      actorId: actorId ?? undefined,
      action: AUDIT_ACTIONS.COMMAND_SET_SEND,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
      meta: { setId: set.id, name: set.name, kind: set.kind },
    });
    await this.devices.republish(deviceId);
  }

  // A set whose last line is spoken goes to the boards that wait for it; each is claimed first, so two looks at once send
  // it once, and given back when the broker is away.
  private async sendQueued(): Promise<void> {
    const queued = { status: "ACTIVE", setQueuedAt: { not: null } } as const satisfies Prisma.DeviceWhereInput;
    for (const set of await this.db.commandSet.findMany({ where: { devices: { some: queued } }, include: HELD })) {
      const { waiting, failed } = await this.voices.unspoken(await this.linesOf(set));
      if (waiting.length + failed.length > 0 || set.items.length + set._count.activities === 0) {
        continue;
      }
      const parcel = await this.parcelOf(set);
      const emptying = await this.emptying(set);
      const boards = await this.db.device.findMany({ where: { ...queued, commandSetId: set.id }, select: { ...TARGET, setQueuedAt: true, setQueuedById: true } });
      for (const { setQueuedAt, setQueuedById, ...target } of boards) {
        const claimed = await this.db.device.updateMany({ where: { deviceId: target.deviceId, setQueuedAt }, data: { setQueuedAt: null } });
        if (claimed.count === 0) {
          continue;
        }
        if (emptying(target)) {
          this.log.warn(`${target.deviceId} keeps its set: its model knows none of a picture's objects in ${set.name} (SET_LACKS_OBJECTS)`);
          continue;
        }
        try {
          await this.deliver(set, parcel, target, setQueuedById);
        } catch (error) {
          await this.db.device.updateMany({ where: { deviceId: target.deviceId, setQueuedAt: null, commandSetId: set.id }, data: { setQueuedAt } });
          throw error;
        }
      }
    }
  }

  /** Send the set again to every board using it that has not taken its latest edit. */
  async sendBehind(id: string, viewer: Viewer): Promise<SentView> {
    const set = await this.held(id);
    const using = await this.db.device.findMany({
      where: { commandSetId: id },
      select: { deviceId: true, commandsSentAt: true, activitiesVersion: true, setQueuedAt: true, features: true },
    });
    const behind = using.filter((one) => one.setQueuedAt === null && lacks(one, set));
    return this.send(
      id,
      behind.map((one) => one.deviceId),
      viewer,
    );
  }

  /** A line has been spoken: the sends that waited for the last of a set's go out. Then, once nothing waits any more, every
   *  board that has its set's latest edit is sent it again with the clips of the lines read anew; one behind waits for a
   *  person, as its set has changed (KEHOACH 10.17). */
  @OnEvent(VOICE_READY)
  async onVoice(): Promise<void> {
    await this.sendQueued();
    if (!(await this.voices.settled())) {
      return;
    }
    for (const set of await this.db.commandSet.findMany({ where: { devices: { some: { status: "ACTIVE" } } }, include: HELD })) {
      const parcel = await this.parcelOf(set);
      const targets = await this.db.device.findMany({
        where: { commandSetId: set.id, status: "ACTIVE", setQueuedAt: null, commandsSentAt: { gte: set.updatedAt } },
        select: TARGET,
      });
      for (const target of targets) {
        const spoke = set.kind === "COMMANDS" && parcel.clips.join() !== target.commandsClips.join();
        const guided = set.kind === "ACTIVITIES" && parcel.activities.digest !== target.activitiesDigest;
        if (spoke) {
          await this.sendCommands(target, parcel);
        }
        if ((guided && (await this.activities.push(target, parcel.activities, null))) || spoke) {
          this.log.log(`${target.deviceId} sent "${set.name}" again with its new clips`);
          await this.devices.republish(target.deviceId);
        }
      }
    }
  }

  // Every line a board with this set speaks: its kinds of work with the shared ones, or its commands' replies.
  private async linesOf(set: Held): Promise<string[]> {
    return set.kind === "ACTIVITIES" ? this.activities.linesIn(set.id) : set.items.map(replyOf).filter((line): line is string => line !== null);
  }

  private async parcelOf(set: Held): Promise<Parcel> {
    const clips = await this.voices.ready(set.items.map(replyOf).filter((line): line is string => line !== null));
    const commands = set.items.map((one) => {
      const clip = clips.get(replyOf(one) ?? "");
      return { id: one.commandId, text: one.text, ...(one.response ? { response: one.response } : {}), ...(clip ? { clip } : {}) };
    });
    return { commands, clips: [...new Set(commands.flatMap((one) => one.clip ?? []))], activities: await this.activities.currentOf(set.id) };
  }

  private async sendCommands(target: ActivityTarget & { commandsVersion: number | null }, parcel: Parcel): Promise<void> {
    const payload: CommandSetPayload = { version: nextVersion(Date.now(), target.commandsVersion, VERSION_MAX), commands: parcel.commands };
    await this.mqtt.send("commands", target.deviceId, payload);
    await this.db.device.update({
      where: { deviceId: target.deviceId },
      data: { commandsVersion: payload.version, commandsRefusal: null, commandsClips: parcel.clips },
    });
  }

  // One thing at a time: a set is commands or kinds of work, never nothing, and work always with the one a board's button
  // begins (KEHOACH 10.17).
  private async checked(kind: CommandSetKind, commands: CommandItemDto[], activityIds: string[]): Promise<Contents> {
    if ((kind === "COMMANDS" ? activityIds : commands).length > 0) {
      throw new BadRequestException("SET_MIXED");
    }
    const fields = repeatedFields(commands);
    if (fields.length > 0) {
      throw new BadRequestException({ message: "COMMAND_REPEATED", fields });
    }
    const activities = await this.db.activity.findMany({
      where: { OR: [{ id: { in: activityIds } }, ...(kind === "ACTIVITIES" ? [{ key: JOURNAL_OTHER_KEY }] : [])] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: { actions: { orderBy: { position: "asc" } } },
    });
    if (activityIds.some((id) => !activities.some((one) => one.id === id))) {
      throw new NotFoundException("ACTIVITY_NOT_FOUND");
    }
    if (commands.length + activities.length === 0) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: [kind === "COMMANDS" ? "commands" : "activityIds"] });
    }
    this.activities.fits(activities);
    return { items: itemsOf(commands), activities };
  }

  private async held(id: string): Promise<Held> {
    const set = await this.db.commandSet.findUnique({ where: { id }, include: HELD });
    if (!set) {
      throw new NotFoundException("COMMAND_SET_NOT_FOUND");
    }
    return set;
  }

  private async named<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("COMMAND_SET_NAME_TAKEN");
      }
      throw error;
    }
  }

  private async behindCounts(sets: CommandSet[]): Promise<Map<string, number>> {
    if (sets.length === 0) {
      return new Map();
    }
    const rows = await this.db.$queryRaw<{ setId: string; behind: bigint }[]>`
      SELECT d."commandSetId" AS "setId", count(*) AS "behind"
        FROM "Device" d JOIN "CommandSet" s ON s."id" = d."commandSetId"
       WHERE d."commandSetId" IN (${Prisma.join(sets.map((one) => one.id))}) AND d."setQueuedAt" IS NULL
         AND (d."commandsSentAt" IS NULL OR d."commandsSentAt" < s."updatedAt"
              OR (d."activitiesVersion" IS NULL AND 'activities' = ANY(d."features")
                  AND EXISTS (SELECT 1 FROM "CommandSetActivity" a WHERE a."setId" = s."id")))
       GROUP BY d."commandSetId"`;
    return new Map(rows.map((one) => [one.setId, Number(one.behind)]));
  }

  private rowOf(set: Held, behind: number): CommandSetRowView {
    return {
      id: set.id,
      name: set.name,
      kind: set.kind,
      note: set.note,
      commandCount: set.items.length,
      activityCount: set._count.activities,
      deviceCount: set._count.devices,
      behindCount: behind,
      updatedAt: set.updatedAt.toISOString(),
    };
  }
}
