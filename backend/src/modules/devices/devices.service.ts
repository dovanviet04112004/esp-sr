import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { Prisma, type Device, type DeviceSnapshot, type User } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { EventPayload } from "../../common/generated/event.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import type { SensorsPayload } from "../../common/generated/sensors.js";
import type { SpeakerRosterPayload } from "../../common/generated/speaker_roster.js";
import type { StatusPayload } from "../../common/generated/status.js";
import type { TelemetryPayload } from "../../common/generated/telemetry.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { deviceScope } from "../../common/guards/scope.guard.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { accountOf, normalPhone, signInName } from "../auth/auth.types.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import {
  CHIPS,
  type AcceptDevicesDto,
  type AddDevicesDto,
  type AddDevicesView,
  type DeviceCountsView,
  type DeviceDetailView,
  type DeviceOwnerView,
  type DeviceView,
  type ListDevicesDto,
  type Show,
  type UpdateDeviceDto,
  type UpdateDevicesDto,
  type UpdatedDevicesView,
} from "./dto/device.dto.js";
import { BOARD_FEED, type BoardFeed } from "./devices.feed.js";

const EVENTS_SHOWN = 12;
const MS_PER_MINUTE = 60_000;
// A handler that throws reaches the bridge, which retries the message rather than lose it (KEHOACH 10.6).
const LOUD = { suppressErrors: false } as const;

type Touched = Pick<Prisma.DeviceUncheckedCreateInput, "online" | "fwVersion" | "modelsVersion" | "visionVersion" | "chip" | "board">;

/** What a status or heartbeat says of the board itself; a value the board reports wins over one typed by hand (KEHOACH 10.5). */
function reported(payload: { chip?: string; board?: string; models?: string; vision?: string }): Touched {
  return {
    ...(payload.chip ? { chip: payload.chip } : {}),
    ...(payload.board ? { board: payload.board } : {}),
    ...(payload.models ? { modelsVersion: payload.models } : {}),
    ...(payload.vision ? { visionVersion: payload.vision } : {}),
  };
}
type Snapped = Omit<Prisma.DeviceSnapshotUncheckedCreateInput, "deviceId">;

type Held = Device & {
  owner: Pick<User, "id" | "name" | "email" | "phone"> | null;
  snapshot: DeviceSnapshot | null;
  commandSet: { id: string; name: string; updatedAt: Date } | null;
};

const HELD = {
  owner: { select: { id: true, name: true, email: true, phone: true } },
  snapshot: true,
  commandSet: { select: { id: true, name: true, updatedAt: true } },
} as const;
// A board refuses a command set with an ERROR event whose code carries this prefix (host/commands.py).
const REFUSAL_PREFIX = "COMMANDS_";

const SHOWN: Record<Show, Prisma.DeviceWhereInput> = {
  online: { status: "ACTIVE", online: true },
  offline: { status: "ACTIVE", online: false },
  pending: { status: "PENDING" },
};

// Staff see one way to reach an owner: the email, or the phone of someone without one (KEHOACH 10.14).
function reachOf(owner: Pick<User, "id" | "name" | "email" | "phone">): DeviceOwnerView {
  return { id: owner.id, name: owner.name, email: owner.email, phone: owner.email ? null : owner.phone };
}

function viewOf(device: Held): DeviceView {
  return {
    deviceId: device.deviceId,
    name: device.name,
    status: device.status,
    chip: device.chip,
    board: device.board,
    online: device.online,
    lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
    fwVersion: device.fwVersion,
    modelsVersion: device.modelsVersion,
    visionVersion: device.visionVersion,
    owner: device.owner && reachOf(device.owner),
    heartbeat: (device.snapshot?.heartbeat as object | null) ?? null,
    sensors: (device.snapshot?.sensors as object | null) ?? null,
    roster: (device.snapshot?.roster as object | null) ?? null,
    commandSet: device.commandSet ? { id: device.commandSet.id, name: device.commandSet.name } : null,
    commandsVersion: device.commandsVersion,
    commandsSentAt: device.commandsSentAt?.toISOString() ?? null,
    commandsBehind: device.commandSet !== null && (device.commandsSentAt === null || device.commandsSentAt < device.commandSet.updatedAt),
    commandsRefusal: device.commandsRefusal,
  };
}

@Injectable()
export class DevicesService {
  constructor(
    private readonly db: PrismaService,
    private readonly bus: EventEmitter2,
    private readonly audit: AuditService,
  ) {}

  /** One page of the boards this viewer may see, waiting ones first, matched and filtered in SQL (KEHOACH 10.12). */
  async list(viewer: Viewer, query: ListDevicesDto): Promise<Page<DeviceView>> {
    const term = query.search?.trim();
    const named = term ? await this.named(term) : null;
    const where: Prisma.DeviceWhereInput = {
      AND: [
        this.seen(viewer),
        query.show ? SHOWN[query.show] : {},
        query.chip ? { chip: query.chip } : {},
        query.commandSetId ? { commandSetId: query.commandSetId } : {},
        named ? { deviceId: { in: named } } : {},
      ],
    };
    // Offline longest first under that filter, so the boards to go and look at lead.
    const orderBy: Prisma.DeviceOrderByWithRelationInput[] =
      query.show === "offline"
        ? [{ lastSeenAt: { sort: "asc", nulls: "first" } }, { deviceId: "asc" }]
        : [{ status: "asc" }, { deviceId: "asc" }];
    const [rows, found] = await Promise.all([
      this.db.device.findMany({ where, orderBy, skip: query.skip, take: query.take, include: HELD }),
      this.db.device.count({ where, take: COUNT_CEILING + 1 }),
    ]);
    return { rows: rows.map(viewOf), ...countedTo(found) };
  }

  /** How many boards stand in each state and on each chip, for the filter's choices and the menu's waiting count. */
  async counts(viewer: Viewer): Promise<DeviceCountsView> {
    const grouped = await this.db.device.groupBy({
      by: ["status", "online", "chip"],
      where: this.seen(viewer),
      _count: { _all: true },
    });
    const counts: DeviceCountsView = { all: 0, online: 0, offline: 0, pending: 0, chips: { esp32s3: 0, esp32s31: 0 } };
    for (const row of grouped) {
      const many = row._count._all;
      counts.all += many;
      counts[row.status === "PENDING" ? "pending" : row.online ? "online" : "offline"] += many;
      const chip = CHIPS.find((one) => one === row.chip);
      if (chip) {
        counts.chips[chip] += many;
      }
    }
    return counts;
  }

  /** The accounts a board can be given to: open USER accounts. */
  async owners(): Promise<DeviceOwnerView[]> {
    const users = await this.db.user.findMany({
      where: { role: "USER", active: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true, email: true, phone: true },
    });
    return users.map(reachOf);
  }

  async detail(deviceId: string): Promise<DeviceDetailView> {
    const device = await this.db.device.findUnique({ where: { deviceId }, include: HELD });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const events = await this.db.deviceEvent.findMany({
      where: { deviceId },
      orderBy: { id: "desc" },
      take: EVENTS_SHOWN,
    });
    return {
      ...viewOf(device),
      telemetry: (device.snapshot?.telemetry as object | null) ?? null,
      heartbeatAt: device.snapshot?.heartbeatAt?.toISOString() ?? null,
      sensorsAt: device.snapshot?.sensorsAt?.toISOString() ?? null,
      rosterAt: device.snapshot?.rosterAt?.toISOString() ?? null,
      events: events.map((event) => ({
        id: event.id.toString(),
        kind: event.kind,
        receivedAt: event.receivedAt.toISOString(),
        payload: event.payload as object,
      })),
    };
  }

  /** Put boards in the registry, one by one or from a list; a line that cannot go in is reported, not fatal. */
  async add(body: AddDevicesDto, viewer: Viewer): Promise<AddDevicesView> {
    const result: AddDevicesView = { added: [], refused: [] };
    const seen = new Set<string>();
    const names = [...new Set(body.items.flatMap((item) => (item.owner ? [signInName(item.owner)] : [])))];
    const owners = await this.db.user.findMany({
      where: { OR: names.map(accountOf), role: "USER", active: true },
      select: { id: true, email: true, phone: true },
    });
    const ownerOf = new Map(owners.flatMap((one) => [...(one.email ? [[one.email, one.id] as const] : []), ...(one.phone ? [[one.phone, one.id] as const] : [])]));
    for (const item of body.items) {
      if (seen.has(item.deviceId)) {
        result.refused.push({ deviceId: item.deviceId, code: "DUPLICATE" });
        continue;
      }
      seen.add(item.deviceId);
      const ownerId = item.owner ? ownerOf.get(signInName(item.owner)) : undefined;
      if (item.owner && !ownerId) {
        result.refused.push({ deviceId: item.deviceId, code: "OWNER_NOT_FOUND" });
        continue;
      }
      const held = {
        status: "ACTIVE" as const,
        name: item.name ?? null,
        ...(ownerId ? { ownerId } : {}),
        ...(item.chip ? { chip: item.chip } : {}),
        ...(item.board ? { board: item.board } : {}),
      };
      const device = await this.db.device.upsert({
        where: { deviceId: item.deviceId },
        create: { deviceId: item.deviceId, ...held },
        update: held,
        include: HELD,
      });
      result.added.push(device.deviceId);
      this.announce("device", device);
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DEVICE_ADD,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: result.added.length === 1 ? (result.added[0] ?? "") : `${result.added.length} boards`,
      meta: { added: result.added, refused: result.refused.length },
    });
    return result;
  }

  /** Take boards waiting on the broker into the registry, all at once. */
  async accept(body: AcceptDevicesDto, viewer: Viewer): Promise<DeviceView[]> {
    if (body.ownerId && !(await this.db.user.count({ where: { id: body.ownerId, role: "USER", active: true } }))) {
      throw new BadRequestException("OWNER_NOT_FOUND");
    }
    await this.db.device.updateMany({
      where: { deviceId: { in: body.deviceIds }, status: "PENDING" },
      data: {
        status: "ACTIVE",
        ...(body.ownerId ? { ownerId: body.ownerId } : {}),
        ...(body.chip ? { chip: body.chip } : {}),
        ...(body.board ? { board: body.board } : {}),
      },
    });
    const devices = await this.db.device.findMany({ where: { deviceId: { in: body.deviceIds } }, include: HELD });
    for (const device of devices) {
      await this.audit.record({
        actorId: viewer.userId,
        action: AUDIT_ACTIONS.DEVICE_ACCEPT,
        subject: AUDIT_SUBJECTS.DEVICE,
        subjectId: device.deviceId,
        meta: { ownerId: device.ownerId, chip: device.chip, board: device.board },
      });
      this.announce("device", device);
    }
    return devices.map(viewOf);
  }

  async update(deviceId: string, patch: UpdateDeviceDto, viewer: Viewer): Promise<DeviceView> {
    const before = await this.db.device.findUnique({ where: { deviceId } });
    if (!before) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (patch.ownerId && !(await this.db.user.count({ where: { id: patch.ownerId, role: "USER", active: true } }))) {
      throw new BadRequestException("OWNER_NOT_FOUND");
    }
    const device = await this.db.device.update({
      where: { deviceId },
      data: { name: patch.name === null ? null : patch.name?.trim(), ownerId: patch.ownerId, chip: patch.chip, board: patch.board },
      include: HELD,
    });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DEVICE_UPDATE,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
      meta: trail(before, { name: patch.name === null ? null : patch.name?.trim(), ownerId: patch.ownerId, chip: patch.chip, board: patch.board }),
    });
    this.announce("device", device);
    return viewOf(device);
  }

  /** Give many boards one owner, chip or board kind at once; only boards in the registry move, each audited. */
  async updateMany(body: UpdateDevicesDto, viewer: Viewer): Promise<UpdatedDevicesView> {
    const patch = { ownerId: body.ownerId, chip: body.chip, board: body.board };
    if (Object.values(patch).every((value) => value === undefined)) {
      throw new BadRequestException("NOTHING_TO_CHANGE");
    }
    if (body.ownerId && !(await this.db.user.count({ where: { id: body.ownerId, role: "USER", active: true } }))) {
      throw new BadRequestException("OWNER_NOT_FOUND");
    }
    const before = await this.db.device.findMany({ where: { deviceId: { in: body.deviceIds }, ...this.seen(viewer) } });
    const ids = before.map((one) => one.deviceId);
    await this.db.device.updateMany({ where: { deviceId: { in: ids } }, data: patch });
    const after = await this.db.device.findMany({ where: { deviceId: { in: ids } }, include: HELD });
    const was = new Map(before.map((one) => [one.deviceId, one]));
    for (const device of after) {
      await this.audit.record({
        actorId: viewer.userId,
        action: AUDIT_ACTIONS.DEVICE_UPDATE,
        subject: AUDIT_SUBJECTS.DEVICE,
        subjectId: device.deviceId,
        meta: trail(was.get(device.deviceId) ?? {}, patch),
      });
      this.announce("device", device);
    }
    return { updated: after.map((one) => one.deviceId).sort() };
  }

  @OnEvent(BOARD_EVENT.status, LOUD)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    const online = message.payload.state === "ONLINE";
    // The broker's kept copy at start says how the board stood, not that it spoke now.
    const fw = message.payload.fw ? { fwVersion: message.payload.fw } : {};
    const device = await this.touch(message, { online, ...fw, ...(online ? reported(message.payload) : {}) }, online && !message.retained);
    await this.snap(message.deviceId, { status: message.payload as unknown as Prisma.InputJsonValue, statusAt: message.receivedAt });
    this.announce("device", device);
  }

  @OnEvent(BOARD_EVENT.heartbeat, LOUD)
  async onHeartbeat(message: BoardMessage<HeartbeatPayload>): Promise<void> {
    const device = await this.touch(message, { online: true, fwVersion: message.payload.fw, ...reported(message.payload) });
    await this.snap(message.deviceId, { heartbeat: message.payload as unknown as Prisma.InputJsonValue, heartbeatAt: message.receivedAt });
    this.announce("device", device);
  }

  @OnEvent(BOARD_EVENT.sensors, LOUD)
  async onSensors(message: BoardMessage<SensorsPayload>): Promise<void> {
    const device = await this.touch(message, { online: true });
    await this.snap(message.deviceId, { sensors: message.payload as unknown as Prisma.InputJsonValue, sensorsAt: message.receivedAt });
    this.announce("device", device);
  }

  // The broker's kept copy at start is the list the board holds, not a sign it spoke now.
  @OnEvent(BOARD_EVENT.roster, LOUD)
  async onRoster(message: BoardMessage<SpeakerRosterPayload>): Promise<void> {
    const touched = await this.touch(message, {}, !message.retained);
    await this.snap(message.deviceId, { roster: message.payload as unknown as Prisma.InputJsonValue, rosterAt: message.receivedAt });
    const device = await this.db.device.findUnique({ where: { deviceId: touched.deviceId }, include: HELD });
    this.announce("device", device ?? touched);
  }

  @OnEvent(BOARD_EVENT.telemetry, LOUD)
  async onTelemetry(message: BoardMessage<TelemetryPayload>): Promise<void> {
    const device = await this.touch(message, { online: true });
    await this.snap(message.deviceId, { telemetry: message.payload as unknown as Prisma.InputJsonValue, telemetryAt: message.receivedAt });
    if (device.status === "ACTIVE" && message.payload.samples.length > 0) {
      await this.fold(message);
    }
    this.publish("telemetry", device, message.payload);
  }

  @OnEvent(BOARD_EVENT.event, LOUD)
  async onEvent(message: BoardMessage<EventPayload>): Promise<void> {
    const device = await this.touch(message, { online: true });
    if (device.status !== "ACTIVE") {
      return;
    }
    const { seq, kind, commandId, speakerId, code } = message.payload;
    if (kind === "ERROR" && code?.startsWith(REFUSAL_PREFIX)) {
      const refused = await this.db.device.update({
        where: { deviceId: message.deviceId },
        data: { commandsRefusal: commandId ? `${code}:${commandId}` : code },
        include: HELD,
      });
      this.announce("device", refused);
    }
    await this.db.deviceEvent.create({
      data: {
        deviceId: message.deviceId,
        seq,
        kind,
        commandId: commandId ?? null,
        speakerId: speakerId ?? null,
        payload: message.payload as unknown as Prisma.InputJsonValue,
        receivedAt: message.receivedAt,
      },
    });
    this.publish("event", device, message.payload);
  }

  /** Tell the sockets a board's row changed after a write made elsewhere, such as a command set sent to it. */
  async republish(deviceId: string): Promise<void> {
    const device = await this.db.device.findUnique({ where: { deviceId }, include: HELD });
    if (device) {
      this.announce("device", device);
    }
  }

  // A USER sees only boards taken into the registry and given to them (KEHOACH 10.4).
  private seen(viewer: Viewer): Prisma.DeviceWhereInput {
    return viewer.role === "USER" ? { status: "ACTIVE", ...deviceScope(viewer) } : {};
  }

  private async named(term: string): Promise<string[]> {
    const rows = await this.db.$queryRaw<{ deviceId: string }[]>`
      SELECT d."deviceId" FROM "Device" d LEFT JOIN "User" u ON u."id" = d."ownerId"
       WHERE ${codeHas(Prisma.sql`d."deviceId"`, term)}
          OR ${foldedHas(Prisma.sql`coalesce(d."name", '')`, term)}
          OR ${foldedHas(Prisma.sql`coalesce(u."name", '')`, term)}
          OR ${codeHas(Prisma.sql`coalesce(u."email", '')`, term)}
          OR ${normalPhone(term) ? codeHas(Prisma.sql`coalesce(u."phone", '')`, normalPhone(term)) : Prisma.sql`FALSE`}`;
    return rows.map((one) => one.deviceId);
  }

  // A board the registry has never seen arrives as PENDING, so a fresh board needs no typing to be found (KEHOACH 10.6).
  private touch(message: BoardMessage, fields: Touched, seen = true): Promise<Held> {
    const at = seen ? { lastSeenAt: message.receivedAt } : {};
    return this.db.device.upsert({
      where: { deviceId: message.deviceId },
      create: { deviceId: message.deviceId, ...fields, ...at },
      update: { ...fields, ...at },
      include: HELD,
    });
  }

  private async snap(deviceId: string, fields: Snapped): Promise<void> {
    await this.db.deviceSnapshot.upsert({ where: { deviceId }, create: { deviceId, ...fields }, update: fields });
  }

  // One row per board per minute: each batch of samples adds to it in one statement, so no count is lost to a race.
  private async fold(message: BoardMessage<TelemetryPayload>): Promise<void> {
    const { samples } = message.payload;
    const minute = new Date(Math.floor(message.receivedAt.getTime() / MS_PER_MINUTE) * MS_PER_MINUTE);
    const voiced = samples.filter((one) => one.vad).length;
    const levelSum = samples.reduce((sum, one) => sum + one.levelDbfs, 0);
    const levelPeak = Math.max(...samples.map((one) => one.levelDbfs));
    const gainSum = samples.reduce((sum, one) => sum + one.gainDb, 0);
    await this.db.$executeRaw`
      INSERT INTO "Telemetry" ("deviceId", "minute", "samples", "voicedSamples", "levelDbfsSum", "levelDbfsPeak", "gainDbSum")
      VALUES (${message.deviceId}, ${minute}, ${samples.length}, ${voiced}, ${levelSum}, ${levelPeak}, ${gainSum})
      ON CONFLICT ("deviceId", "minute") DO UPDATE SET
        "samples" = "Telemetry"."samples" + EXCLUDED."samples",
        "voicedSamples" = "Telemetry"."voicedSamples" + EXCLUDED."voicedSamples",
        "levelDbfsSum" = "Telemetry"."levelDbfsSum" + EXCLUDED."levelDbfsSum",
        "levelDbfsPeak" = GREATEST("Telemetry"."levelDbfsPeak", EXCLUDED."levelDbfsPeak"),
        "gainDbSum" = "Telemetry"."gainDbSum" + EXCLUDED."gainDbSum"`;
  }

  private announce(feed: "device", device: Held): void {
    this.publish(feed, device, viewOf(device));
  }

  private publish(feed: BoardFeed["feed"], device: Held, body: unknown): void {
    this.bus.emit(BOARD_FEED, {
      feed,
      deviceId: device.deviceId,
      ownerId: device.ownerId,
      active: device.status === "ACTIVE",
      body,
    } satisfies BoardFeed);
  }
}
