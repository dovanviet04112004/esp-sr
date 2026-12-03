import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { Prisma, type Device, type DeviceSnapshot, type User } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { EventPayload } from "../../common/generated/event.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import type { SensorsPayload } from "../../common/generated/sensors.js";
import type { StatusPayload } from "../../common/generated/status.js";
import type { TelemetryPayload } from "../../common/generated/telemetry.js";
import { deviceScope } from "../../common/guards/scope.guard.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { normalEmail } from "../auth/auth.types.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import type {
  AcceptDevicesDto,
  AddDevicesDto,
  AddDevicesView,
  DeviceDetailView,
  DeviceOwnerView,
  DeviceView,
  UpdateDeviceDto,
} from "./dto/device.dto.js";
import { BOARD_FEED, type BoardFeed } from "./devices.feed.js";

const EVENTS_SHOWN = 50;
const MS_PER_MINUTE = 60_000;
// A handler that throws reaches the bridge, which retries the message rather than lose it (KEHOACH 10.6).
const LOUD = { suppressErrors: false } as const;

type Touched = Pick<Prisma.DeviceUncheckedCreateInput, "online" | "fwVersion" | "modelsVersion">;
type Snapped = Omit<Prisma.DeviceSnapshotUncheckedCreateInput, "deviceId">;

type Held = Device & { owner: Pick<User, "id" | "name" | "email"> | null; snapshot: DeviceSnapshot | null };

const HELD = { owner: { select: { id: true, name: true, email: true } }, snapshot: true } as const;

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
    owner: device.owner,
    heartbeat: (device.snapshot?.heartbeat as object | null) ?? null,
    sensors: (device.snapshot?.sensors as object | null) ?? null,
  };
}

@Injectable()
export class DevicesService {
  constructor(
    private readonly db: PrismaService,
    private readonly bus: EventEmitter2,
    private readonly audit: AuditService,
  ) {}

  async list(viewer: Viewer): Promise<DeviceView[]> {
    const devices = await this.db.device.findMany({
      where: { status: "ACTIVE", ...deviceScope(viewer) },
      orderBy: [{ online: "desc" }, { deviceId: "asc" }],
      include: HELD,
    });
    return devices.map(viewOf);
  }

  async pending(): Promise<DeviceView[]> {
    const devices = await this.db.device.findMany({ where: { status: "PENDING" }, orderBy: { lastSeenAt: "desc" }, include: HELD });
    return devices.map(viewOf);
  }

  /** The accounts a board can be given to: open USER accounts. */
  owners(): Promise<DeviceOwnerView[]> {
    return this.db.user.findMany({
      where: { role: "USER", active: true },
      orderBy: { email: "asc" },
      select: { id: true, name: true, email: true },
    });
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
    const emails = [...new Set(body.items.flatMap((item) => (item.ownerEmail ? [normalEmail(item.ownerEmail)] : [])))];
    const owners = await this.db.user.findMany({
      where: { email: { in: emails }, role: "USER", active: true },
      select: { id: true, email: true },
    });
    const ownerOf = new Map(owners.map((one) => [one.email, one.id]));
    for (const item of body.items) {
      if (seen.has(item.deviceId)) {
        result.refused.push({ deviceId: item.deviceId, code: "DUPLICATE" });
        continue;
      }
      seen.add(item.deviceId);
      const ownerId = item.ownerEmail ? ownerOf.get(normalEmail(item.ownerEmail)) : undefined;
      if (item.ownerEmail && !ownerId) {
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

  @OnEvent(BOARD_EVENT.status, LOUD)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    const online = message.payload.state === "ONLINE";
    // The broker's kept copy at start says how the board stood, not that it spoke now.
    const device = await this.touch(message, { online, ...(message.payload.fw ? { fwVersion: message.payload.fw } : {}) }, online && !message.retained);
    await this.snap(message.deviceId, { status: message.payload as unknown as Prisma.InputJsonValue, statusAt: message.receivedAt });
    this.announce("device", device);
  }

  @OnEvent(BOARD_EVENT.heartbeat, LOUD)
  async onHeartbeat(message: BoardMessage<HeartbeatPayload>): Promise<void> {
    const { fw, models } = message.payload;
    const device = await this.touch(message, { online: true, fwVersion: fw, ...(models ? { modelsVersion: models } : {}) });
    await this.snap(message.deviceId, { heartbeat: message.payload as unknown as Prisma.InputJsonValue, heartbeatAt: message.receivedAt });
    this.announce("device", device);
  }

  @OnEvent(BOARD_EVENT.sensors, LOUD)
  async onSensors(message: BoardMessage<SensorsPayload>): Promise<void> {
    const device = await this.touch(message, { online: true });
    await this.snap(message.deviceId, { sensors: message.payload as unknown as Prisma.InputJsonValue, sensorsAt: message.receivedAt });
    this.announce("device", device);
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
    const { seq, kind, commandId, speakerId } = message.payload;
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
