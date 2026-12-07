import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { Prisma, type Device, type DeviceSnapshot, type Project, type Release, type User } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { EventPayload } from "../../common/generated/event.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import type { SensorsPayload } from "../../common/generated/sensors.js";
import type { SpeakerRosterPayload } from "../../common/generated/speaker_roster.js";
import type { StatusPayload } from "../../common/generated/status.js";
import type { TelemetryPayload } from "../../common/generated/telemetry.js";
import type { WifiStatePayload } from "../../common/generated/wifi_state.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { deviceScope } from "../../common/guards/scope.guard.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { accountOf, normalPhone, signInName } from "../auth/auth.types.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { itemKey, NoticeItemsService } from "../notifications/notice-items.service.js";
import { newestByTarget, targetKey, updateOf } from "../releases/rollouts.service.js";
import {
  CHIPS,
  type AcceptDevicesDto,
  type AddDevicesDto,
  type AddDevicesView,
  type BoardUpdate,
  type DeviceCountsView,
  type DeviceDetailView,
  type DeviceOwnerView,
  type DeviceView,
  type ListDevicesDto,
  type Show,
  type TicketResetView,
  type UpdateDeviceDto,
  type UpdateDevicesDto,
  type UpdatedDevicesView,
} from "./dto/device.dto.js";
import { BoardOps } from "./board-ops.service.js";
import { BoardTickets } from "./board-tickets.service.js";
import { BOARD_FEED, DEVICE_ACCEPTED, type BoardFeed, type DeviceAccepted } from "./devices.feed.js";

const EVENTS_SHOWN = 12;
const MS_PER_MINUTE = 60_000;
const MS_PER_S = 1000;
// A handler that throws reaches the bridge, which retries the message rather than lose it (KEHOACH 10.6).
const LOUD = { suppressErrors: false } as const;

type Touched = Pick<Prisma.DeviceUncheckedCreateInput, "online" | "fwVersion" | "modelsVersion" | "visionVersion" | "chip" | "board" | "ip">;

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
  otaRelease: Pick<Release, "kind" | "version"> | null;
  project: Pick<Project, "id" | "key" | "name"> | null;
};

const HELD = {
  owner: { select: { id: true, name: true, email: true, phone: true } },
  snapshot: true,
  commandSet: { select: { id: true, name: true, updatedAt: true } },
  otaRelease: { select: { kind: true, version: true } },
  project: { select: { id: true, key: true, name: true } },
} as const;
// A board refuses a command set with an ERROR event whose code carries this prefix (host/commands.py).
const REFUSAL_PREFIX = "COMMANDS_";

// update is read in SQL against the newest releases, so it has no fixed filter here.
const SHOWN: Record<Exclude<Show, "update">, Prisma.DeviceWhereInput> = {
  online: { status: "ACTIVE", online: true },
  offline: { status: "ACTIVE", online: false },
  pending: { status: "PENDING" },
};

// Staff see one way to reach an owner: the email, or the phone of someone without one (KEHOACH 10.14).
function reachOf(owner: Pick<User, "id" | "name" | "email" | "phone">): DeviceOwnerView {
  return { id: owner.id, name: owner.name, email: owner.email, phone: owner.email ? null : owner.phone };
}

function numberIn(body: Prisma.JsonValue | undefined, key: string): number | null {
  const value = body && typeof body === "object" && !Array.isArray(body) ? body[key] : undefined;
  return typeof value === "number" ? value : null;
}

function viewOf(device: Held, update: BoardUpdate | null): DeviceView {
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
    ip: device.ip,
    webPin: device.webPin,
    webPinSent: device.webPinSent,
    owner: device.owner && reachOf(device.owner),
    heartbeat: (device.snapshot?.heartbeat as object | null) ?? null,
    sensors: (device.snapshot?.sensors as object | null) ?? null,
    roster: (device.snapshot?.roster as object | null) ?? null,
    wifi: (device.snapshot?.wifi as object | null) ?? null,
    volumePercent: numberIn(device.snapshot?.heartbeat, "volumePercent"),
    commandSet: device.commandSet ? { id: device.commandSet.id, name: device.commandSet.name } : null,
    project: device.project ? { id: device.project.id, key: device.project.key, name: device.project.name } : null,
    commandsVersion: device.commandsVersion,
    commandsSentAt: device.commandsSentAt?.toISOString() ?? null,
    commandsBehind: device.commandSet !== null && (device.commandsSentAt === null || device.commandsSentAt < device.commandSet.updatedAt),
    commandsRefusal: device.commandsRefusal,
    update,
  };
}

// What a USER sees of a board: its versions, chip, health and update stay with staff (KEHOACH 10.4).
function plainView(view: DeviceView): DeviceView {
  return { ...view, chip: null, fwVersion: null, modelsVersion: null, visionVersion: null, heartbeat: null, commandsRefusal: null, update: null, project: null };
}

@Injectable()
export class DevicesService {
  private readonly log = new Logger(DevicesService.name);
  private readonly otaWaitMs: number;
  private readonly recordingBoards: string[];

  constructor(
    private readonly db: PrismaService,
    private readonly bus: EventEmitter2,
    private readonly audit: AuditService,
    private readonly ops: BoardOps,
    private readonly items: NoticeItemsService,
    private readonly tickets: BoardTickets,
    config: ConfigService<Env, true>,
  ) {
    this.otaWaitMs = config.get("OTA_WAIT_SECONDS", { infer: true }) * MS_PER_S;
    this.recordingBoards = config.get("RECORDING_BOARDS", { infer: true }).split(",");
  }

  /** One page of the boards this viewer may see, waiting ones first, matched and filtered in SQL (KEHOACH 10.12). */
  async list(viewer: Viewer, query: ListDevicesDto): Promise<Page<DeviceView>> {
    const term = query.search?.trim();
    const named = term ? await this.named(term) : null;
    const where: Prisma.DeviceWhereInput = {
      AND: [
        this.seen(viewer),
        query.show === "update" ? { id: { in: await this.behind() } } : query.show ? SHOWN[query.show] : {},
        query.chip ? { chip: query.chip } : {},
        query.commandSetId ? { commandSetId: query.commandSetId } : {},
        query.group ? { groups: { some: { groupId: query.group } } } : {},
        query.project && viewer.role !== "USER" ? { projectId: query.project } : {},
        query.recording ? { status: "ACTIVE", board: { in: this.recordingBoards } } : {},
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
    const views = await this.views(rows);
    return { rows: viewer.role === "USER" ? views.map(plainView) : views, ...countedTo(found) };
  }

  /** How many boards stand in each state and on each chip, for the filter's choices and the menu's waiting count. */
  async counts(viewer: Viewer): Promise<DeviceCountsView> {
    const [grouped, update, projects] = await Promise.all([
      this.db.device.groupBy({ by: ["status", "online", "chip"], where: this.seen(viewer), _count: { _all: true } }),
      this.behind().then((ids) => this.db.device.count({ where: { AND: [this.seen(viewer), { id: { in: ids } }] } })),
      viewer.role === "USER"
        ? []
        : this.db.project.findMany({ orderBy: [{ name: "asc" }, { key: "asc" }], select: { id: true, key: true, name: true, _count: { select: { devices: true } } } }),
    ]);
    const counts: DeviceCountsView = {
      all: 0,
      online: 0,
      offline: 0,
      pending: 0,
      update,
      chips: { esp32s3: 0, esp32s31: 0 },
      projects: projects.map(({ _count, ...project }) => ({ ...project, count: _count.devices })),
    };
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

  async detail(deviceId: string, viewer: Viewer): Promise<DeviceDetailView> {
    const device = await this.db.device.findUnique({ where: { deviceId }, include: HELD });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const events = await this.db.deviceEvent.findMany({
      where: { deviceId, ...(viewer.role === "USER" ? { ownerId: viewer.userId } : {}) },
      orderBy: { id: "desc" },
      take: EVENTS_SHOWN,
    });
    const [view] = await this.views([device]);
    const user = viewer.role === "USER";
    return {
      ...(user ? plainView(view) : view),
      telemetry: user ? null : ((device.snapshot?.telemetry as object | null) ?? null),
      heartbeatAt: user ? null : (device.snapshot?.heartbeatAt?.toISOString() ?? null),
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
      const was = await this.db.device.findUnique({ where: { deviceId: item.deviceId }, select: { ownerId: true } });
      const device = await this.db.device.upsert({
        where: { deviceId: item.deviceId },
        create: { deviceId: item.deviceId, ...held },
        update: held,
        include: HELD,
      });
      result.added.push(device.deviceId);
      this.announce("device", device);
      await ((was?.ownerId ?? null) !== device.ownerId ? this.ops.handOver(device.deviceId) : this.ops.syncPin(device.deviceId));
      await this.tickets.offer(device.deviceId);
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
    if (body.projectId && !(await this.db.project.count({ where: { id: body.projectId } }))) {
      throw new BadRequestException("PROJECT_NOT_FOUND");
    }
    const waiting = await this.db.device.findMany({
      where: { deviceId: { in: body.deviceIds }, status: "PENDING" },
      select: { deviceId: true, ownerId: true },
    });
    const taken = new Map(waiting.map((one) => [one.deviceId, one.ownerId]));
    await this.db.device.updateMany({
      where: { deviceId: { in: body.deviceIds }, status: "PENDING" },
      data: {
        status: "ACTIVE",
        ...(body.ownerId ? { ownerId: body.ownerId } : {}),
        ...(body.chip ? { chip: body.chip } : {}),
        ...(body.board ? { board: body.board } : {}),
        ...(body.projectId ? { projectId: body.projectId } : {}),
      },
    });
    const devices = await this.db.device.findMany({ where: { deviceId: { in: body.deviceIds } }, include: HELD });
    for (const device of devices) {
      await this.audit.record({
        actorId: viewer.userId,
        action: AUDIT_ACTIONS.DEVICE_ACCEPT,
        subject: AUDIT_SUBJECTS.DEVICE,
        subjectId: device.deviceId,
        meta: { ownerId: device.ownerId, chip: device.chip, board: device.board, projectId: device.projectId },
      });
      this.announce("device", device);
      if (taken.has(device.deviceId)) {
        await this.items.close(itemKey("BOARD_PENDING", device.deviceId), { state: "DONE", outcome: "ACCEPTED", actorId: viewer.userId });
      }
      // A board back from a removed ticket to the owner it had keeps the voices it holds.
      const handed = taken.has(device.deviceId) && device.ownerId !== null && taken.get(device.deviceId) !== device.ownerId;
      await (handed ? this.ops.handOver(device.deviceId) : this.ops.syncPin(device.deviceId));
      await this.tickets.offer(device.deviceId);
      if (taken.has(device.deviceId)) {
        await this.bus.emitAsync(DEVICE_ACCEPTED, { deviceId: device.deviceId, actorId: viewer.userId } satisfies DeviceAccepted);
      }
    }
    return this.views(devices);
  }

  async update(deviceId: string, patch: UpdateDeviceDto, viewer: Viewer): Promise<DeviceView> {
    const before = await this.db.device.findUnique({ where: { deviceId } });
    if (!before) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (patch.ownerId && !(await this.db.user.count({ where: { id: patch.ownerId, role: "USER", active: true } }))) {
      throw new BadRequestException("OWNER_NOT_FOUND");
    }
    if (patch.projectId && !(await this.db.project.count({ where: { id: patch.projectId } }))) {
      throw new BadRequestException("PROJECT_NOT_FOUND");
    }
    const device = await this.db.device.update({
      where: { deviceId },
      data: { name: patch.name === null ? null : patch.name?.trim(), ownerId: patch.ownerId, chip: patch.chip, board: patch.board, projectId: patch.projectId },
      include: HELD,
    });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DEVICE_UPDATE,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
      meta: trail(before, {
        name: patch.name === null ? null : patch.name?.trim(),
        ownerId: patch.ownerId,
        chip: patch.chip,
        board: patch.board,
        projectId: patch.projectId,
      }),
    });
    this.announce("device", device);
    await (before.ownerId !== device.ownerId ? this.ops.handOver(deviceId) : this.ops.syncPin(deviceId));
    const [view] = await this.views([device]);
    return view;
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
      await (was.get(device.deviceId)?.ownerId !== device.ownerId ? this.ops.handOver(device.deviceId) : this.ops.syncPin(device.deviceId));
    }
    return { updated: after.map((one) => one.deviceId).sort() };
  }

  /** Take a board's broker ticket away (KEHOACH 10.6): it waits to be accepted again, logging in with the batch token,
   *  and loses its PIN with its ACTIVE state. */
  async resetTicket(deviceId: string, viewer: Viewer): Promise<TicketResetView> {
    const before = await this.db.device.findUnique({ where: { deviceId }, select: { status: true, ticketUsedAt: true } });
    if (!before) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const closed = await this.tickets.revoke(deviceId);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DEVICE_TICKET_RESET,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
      meta: { status: before.status, ticketUsed: before.ticketUsedAt !== null, closed },
    });
    await this.ops.syncPin(deviceId);
    await this.republish(deviceId);
    return { closed };
  }

  @OnEvent(BOARD_EVENT.status, LOUD)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    const online = message.payload.state === "ONLINE";
    // The broker's kept copy at start says how the board stood, not that it spoke now.
    const fw = message.payload.fw ? { fwVersion: message.payload.fw } : {};
    const at = online && message.payload.ip ? { ip: message.payload.ip } : {};
    const touched = await this.touch(message, { online, ...fw, ...at, ...(online ? reported(message.payload) : {}) }, online && !message.retained);
    const device = message.payload.project ? await this.place(touched, message.payload.project, message.payload) : touched;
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

  // Like the roster, the broker's kept copy at start is the board's Wi-Fi as it last told it, not a sign it spoke now.
  @OnEvent(BOARD_EVENT.wifi, LOUD)
  async onWifi(message: BoardMessage<WifiStatePayload>): Promise<void> {
    const touched = await this.touch(message, {}, !message.retained);
    await this.snap(message.deviceId, { wifi: message.payload as unknown as Prisma.InputJsonValue, wifiAt: message.receivedAt });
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
    this.publish("telemetry", device, message.payload, null);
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
        ownerId: device.ownerId,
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

  /** Each board's view with its update label, read against the newest release of each kind for its chip and board. */
  private async views(devices: Held[]): Promise<DeviceView[]> {
    const newest = devices.some((one) => one.status === "ACTIVE") ? await newestByTarget(this.db) : new Map();
    const now = Date.now();
    return devices.map((device) => viewOf(device, updateOf(device, device.otaRelease, newest.get(targetKey(device)) ?? {}, now, this.otaWaitMs)));
  }

  /** Ids of the boards taken in that run something older than the newest release of some kind for their chip and board
   *  (KEHOACH 10.10). */
  async behind(): Promise<string[]> {
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      WITH newest AS (
        SELECT DISTINCT ON ("kind", "chip", "board") "kind", "chip", "board", "version"
          FROM "Release" ORDER BY "kind", "chip", "board", "createdAt" DESC, "id" DESC)
      SELECT DISTINCT d."id" FROM "Device" d JOIN newest n ON n."chip" = d."chip" AND n."board" = d."board"
       WHERE d."status" = 'ACTIVE'
         AND CASE n."kind"
               WHEN 'FIRMWARE' THEN d."fwVersion" IS NULL OR d."fwVersion" !~ '^[0-9]+[.][0-9]+[.][0-9]+$'
                 OR string_to_array(d."fwVersion", '.')::int[] < string_to_array(n."version", '.')::int[]
               WHEN 'MODELS' THEN n."version" IS DISTINCT FROM d."modelsVersion"
               ELSE n."version" IS DISTINCT FROM d."visionVersion"
             END`;
    return rows.map((one) => one.id);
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
  // The project a board reports: a key never seen makes its row; a board waiting or without one joins it (KEHOACH 10.6).
  private async place(device: Held, key: string, payload: { chip?: string; board?: string }): Promise<Held> {
    await this.db.project.createMany({ data: [{ key, name: key, chip: payload.chip ?? null, board: payload.board ?? null }], skipDuplicates: true });
    const project = await this.db.project.findUniqueOrThrow({ where: { key }, select: { id: true } });
    if (device.projectId === project.id || (device.status === "ACTIVE" && device.projectId !== null)) {
      return device;
    }
    return this.db.device.update({ where: { deviceId: device.deviceId }, data: { projectId: project.id }, include: HELD });
  }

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
      INSERT INTO "Telemetry" ("deviceId", "minute", "samples", "voicedSamples", "levelDbfsSum", "levelDbfsPeak", "gainDbSum", "ownerId")
      VALUES (${message.deviceId}, ${minute}, ${samples.length}, ${voiced}, ${levelSum}, ${levelPeak}, ${gainSum},
        (SELECT "ownerId" FROM "Device" WHERE "deviceId" = ${message.deviceId}))
      ON CONFLICT ("deviceId", "minute") DO UPDATE SET
        "samples" = "Telemetry"."samples" + EXCLUDED."samples",
        "voicedSamples" = "Telemetry"."voicedSamples" + EXCLUDED."voicedSamples",
        "levelDbfsSum" = "Telemetry"."levelDbfsSum" + EXCLUDED."levelDbfsSum",
        "levelDbfsPeak" = GREATEST("Telemetry"."levelDbfsPeak", EXCLUDED."levelDbfsPeak"),
        "gainDbSum" = "Telemetry"."gainDbSum" + EXCLUDED."gainDbSum"`;
  }

  // The label needs the newest releases, so the row goes out once they are read; a failed read loses this one news.
  private announce(feed: "device", device: Held): void {
    this.views([device]).then(
      ([view]) => this.publish(feed, device, view, plainView(view)),
      (error: Error) => this.log.warn(`news of ${device.deviceId} not sent: ${error.message}`),
    );
  }

  private publish(feed: BoardFeed["feed"], device: Held, body: unknown, forOwner?: unknown): void {
    this.bus.emit(BOARD_FEED, {
      feed,
      deviceId: device.deviceId,
      ownerId: device.ownerId,
      active: device.status === "ACTIVE",
      body,
      forOwner,
    } satisfies BoardFeed);
  }
}
