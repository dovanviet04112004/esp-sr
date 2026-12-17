import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { Prisma, type CommandSet, type CommandSetItem, type CommandSetKind } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { commandSetSchema, type CommandSetPayload } from "../../common/generated/command_set.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import { foldedHas, PrismaService } from "../../database/prisma.service.js";
import { ActivitiesService, ACTIVITY_TARGET, spokenBy, worded, type ActivityTarget, type CurrentSet } from "../activities/activities.service.js";
import { activitiesIn, classLabels, replyOf, visionClasses, type WholeActivity } from "../activities/activity-lines.js";
import { objectsOf } from "../activities/activity-set.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { DevicesService } from "../devices/devices.service.js";
import { featuresOf } from "../devices/features.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { VOICE_READY, VoicesService } from "../voices/voices.service.js";
import { lacks, nextVersion, repeatedFields } from "./command-rules.js";
import type {
  CommandItemDto,
  CommandSetDeviceView,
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

type Held = CommandSet & { items: CommandSetItem[]; _count: { devices: number; activities: number } };
const HELD = {
  items: { orderBy: { position: "asc" } },
  _count: { select: { devices: true, activities: true } },
} as const satisfies Prisma.CommandSetInclude;
const TARGET = { ...ACTIVITY_TARGET, commandsVersion: true, commandsClips: true } as const satisfies Prisma.DeviceSelect;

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
export class CommandsService {
  private readonly log = new Logger(CommandsService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly mqtt: MqttService,
    private readonly devices: DevicesService,
    private readonly activities: ActivitiesService,
    private readonly voices: VoicesService,
    private readonly audit: AuditService,
  ) {}

  async list(query: ListCommandSetsDto): Promise<Page<CommandSetRowView>> {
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
        include: HELD,
      }),
      this.db.commandSet.count({ where, take: COUNT_CEILING + 1 }),
    ]);
    const behind = await this.behindCounts(sets);
    return { rows: sets.map((set) => this.rowOf(set, behind.get(set.id) ?? 0)), ...countedTo(found) };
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
        commandsRefusal: true,
        activitiesVersion: true,
        activitiesRefusal: true,
        features: true,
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
      devices: devices.map(
        (one): CommandSetDeviceView => ({
          deviceId: one.deviceId,
          name: one.name,
          online: one.online,
          behind: lacks(one, set),
          commandsRefusal: one.commandsRefusal ?? one.activitiesRefusal,
        }),
      ),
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
        // Touched even when only the lines changed, so the boards using the set read as behind.
        return tx.commandSet.update({ where: { id }, data: { ...patch, updatedAt: new Date() } });
      }),
    );
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.COMMAND_SET_UPDATE,
      subject: AUDIT_SUBJECTS.COMMAND_SET,
      subjectId: id,
      meta: {
        ...trail(before, patch),
        ...(body.commands ? { commands: { from: before.items.length, to: body.commands.length } } : {}),
        ...(body.activityIds ? { activities: { from: before._count.activities, to: body.activityIds.length } } : {}),
      },
    });
    return this.get(id);
  }

  async remove(id: string, viewer: Viewer): Promise<void> {
    const set = await this.held(id);
    if (set._count.devices > 0) {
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
   *  that does not know an object, no card for the voice, lines still unspoken. */
  async check(id: string, deviceIds: string[]): Promise<SetCheckView> {
    const set = await this.held(id);
    const [activities, labels, classes] = [await activitiesIn(this.db, id), await classLabels(this.db), await visionClasses(this.db)];
    const boards = await this.db.device.findMany({
      where: { deviceId: { in: deviceIds }, status: "ACTIVE" },
      orderBy: { deviceId: "asc" },
      select: { deviceId: true, name: true, online: true, chip: true, board: true, features: true, visionVersion: true, snapshot: { select: { heartbeat: true } } },
    });
    const asked = objectsOf(activities);
    const releases = await this.db.release.findMany({ where: { kind: "VISION" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, version: true, chip: true, board: true } });
    const guides = set.kind === "ACTIVITIES";
    const waiting = guides ? await this.voices.waiting(await this.activities.linesIn(id)) : 0;
    return {
      waiting,
      rows: boards.map((one) => {
        const known = classes.get(one.visionVersion ?? "");
        const strange = known ? asked.filter((name) => !known.has(name)) : [];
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
          release: strange.length > 0 && better ? { id: better.id, version: better.version } : null,
          card: heartbeat?.sd?.mounted ?? null,
        };
      }),
    };
  }

  /** Send the set retained to each board, in place of the one it had. A board that holds any kind of work listens for those
   *  alone, so a set of commands also empties what it held of them (KEHOACH 3.22, 10.17). */
  async send(id: string, deviceIds: string[], viewer: Pick<Viewer, "userId">): Promise<SentView> {
    const set = await this.held(id);
    if (set.items.length + set._count.activities === 0) {
      throw new ConflictException("SET_EMPTY");
    }
    const parcel = await this.parcelOf(set);
    const targets = await this.db.device.findMany({
      where: { deviceId: { in: deviceIds }, status: "ACTIVE" },
      select: TARGET,
      orderBy: { deviceId: "asc" },
    });
    const sent: string[] = [];
    const skipped: SentView["skipped"] = [];
    for (const target of targets) {
      // A board that cannot guide a journal would be left hearing nothing at all.
      if (set.kind === "ACTIVITIES" && !featuresOf(target).includes("activities")) {
        skipped.push({ deviceId: target.deviceId, reason: "FEATURE_MISSING" });
        continue;
      }
      if (set.kind === "COMMANDS") {
        await this.sendCommands(target, parcel);
      }
      await this.activities.push(target, parcel.activities, viewer.userId);
      await this.db.device.update({ where: { deviceId: target.deviceId }, data: { commandSetId: set.id, commandsSentAt: new Date() } });
      await this.audit.record({
        actorId: viewer.userId,
        action: AUDIT_ACTIONS.COMMAND_SET_SEND,
        subject: AUDIT_SUBJECTS.DEVICE,
        subjectId: target.deviceId,
        meta: { setId: id, name: set.name, kind: set.kind },
      });
      await this.devices.republish(target.deviceId);
      sent.push(target.deviceId);
    }
    return { sent, skipped };
  }

  /** Send the set again to every board using it that has not taken its latest edit. */
  async sendBehind(id: string, viewer: Viewer): Promise<SentView> {
    const set = await this.held(id);
    const using = await this.db.device.findMany({
      where: { commandSetId: id },
      select: { deviceId: true, commandsSentAt: true, activitiesVersion: true, features: true },
    });
    const behind = using.filter((one) => lacks(one, set));
    return this.send(
      id,
      behind.map((one) => one.deviceId),
      viewer,
    );
  }

  /** No line waits for its clip any more: every board that has its set's latest edit is sent it again with the clips it
   *  lacks; one behind waits for a person, as its set has changed (KEHOACH 10.17). */
  @OnEvent(VOICE_READY)
  async onVoice(): Promise<void> {
    if (!(await this.voices.settled())) {
      return;
    }
    for (const set of await this.db.commandSet.findMany({ where: { devices: { some: { status: "ACTIVE" } } }, include: HELD })) {
      const parcel = await this.parcelOf(set);
      const targets = await this.db.device.findMany({
        where: { commandSetId: set.id, status: "ACTIVE", commandsSentAt: { gte: set.updatedAt } },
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

  // One thing at a time: a set is commands or kinds of work, and never holds nothing (KEHOACH 10.17).
  private async checked(kind: CommandSetKind, commands: CommandItemDto[], activityIds: string[]): Promise<Contents> {
    const [own, other] = kind === "COMMANDS" ? [commands, activityIds] : [activityIds, commands];
    if (other.length > 0) {
      throw new BadRequestException("SET_MIXED");
    }
    if (own.length === 0) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: [kind === "COMMANDS" ? "commands" : "activityIds"] });
    }
    const fields = repeatedFields(commands);
    if (fields.length > 0) {
      throw new BadRequestException({ message: "COMMAND_REPEATED", fields });
    }
    const activities = await this.db.activity.findMany({
      where: { id: { in: activityIds } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: { actions: { orderBy: { position: "asc" } } },
    });
    if (activities.length !== activityIds.length) {
      throw new NotFoundException("ACTIVITY_NOT_FOUND");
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
       WHERE d."commandSetId" IN (${Prisma.join(sets.map((one) => one.id))})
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
