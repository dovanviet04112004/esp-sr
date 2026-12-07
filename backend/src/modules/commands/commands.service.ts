import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type CommandSet, type CommandSetItem } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { commandSetSchema, type CommandSetPayload } from "../../common/generated/command_set.js";
import { foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { DevicesService } from "../devices/devices.service.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { nextVersion, repeatedFields } from "./command-rules.js";
import type {
  CommandItemDto,
  CommandSetDeviceView,
  CommandSetRowView,
  CommandSetView,
  CreateCommandSetDto,
  ListCommandSetsDto,
  SentView,
  UpdateCommandSetDto,
} from "./dto/command-set.dto.js";

const VERSION_MAX = commandSetSchema.shape.version.maxValue ?? Number.MAX_SAFE_INTEGER;
// The set page names a few boards; the device list filtered by the set holds them all.
const DEVICES_SHOWN = 5;

type Held = CommandSet & { items: CommandSetItem[]; _count: { devices: number } };

function itemsOf(commands: CommandItemDto[]): Prisma.CommandSetItemCreateWithoutSetInput[] {
  return commands.map((one, position) => ({ position, commandId: one.id, text: one.text.trim(), response: one.response ?? null }));
}

/** Refuse a set the board would refuse: ids or lines that tie, as host/commands.py does (KEHOACH 10.6). */
function checked(commands: CommandItemDto[]): void {
  const fields = repeatedFields(commands);
  if (fields.length > 0) {
    throw new BadRequestException({ message: "COMMAND_REPEATED", fields });
  }
}

@Injectable()
export class CommandsService {
  constructor(
    private readonly db: PrismaService,
    private readonly mqtt: MqttService,
    private readonly devices: DevicesService,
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
        include: { items: true, _count: { select: { devices: true } } },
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
      select: { deviceId: true, name: true, online: true, commandsSentAt: true, commandsRefusal: true },
    });
    const behind = await this.behindCounts([set]);
    return {
      ...this.rowOf(set, behind.get(id) ?? 0),
      commands: set.items.map((one) => ({ id: one.commandId, text: one.text, response: one.response })),
      devices: devices.map(
        (one): CommandSetDeviceView => ({
          deviceId: one.deviceId,
          name: one.name,
          online: one.online,
          behind: one.commandsSentAt === null || one.commandsSentAt < set.updatedAt,
          commandsRefusal: one.commandsRefusal,
        }),
      ),
    };
  }

  async create(body: CreateCommandSetDto, viewer: Viewer): Promise<CommandSetView> {
    checked(body.commands);
    const set = await this.named(() =>
      this.db.commandSet.create({
        data: { name: body.name.trim(), note: body.note?.trim() || null, items: { create: itemsOf(body.commands) } },
      }),
    );
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.COMMAND_SET_CREATE,
      subject: AUDIT_SUBJECTS.COMMAND_SET,
      subjectId: set.id,
      meta: { name: set.name, commands: body.commands.length },
    });
    return this.get(set.id);
  }

  async update(id: string, body: UpdateCommandSetDto, viewer: Viewer): Promise<CommandSetView> {
    const before = await this.held(id);
    if (body.commands) {
      checked(body.commands);
    }
    const patch = { name: body.name?.trim(), note: body.note === null ? null : body.note?.trim() };
    await this.named(() =>
      this.db.$transaction(async (tx) => {
        if (body.commands) {
          await tx.commandSetItem.deleteMany({ where: { setId: id } });
          await tx.commandSetItem.createMany({ data: itemsOf(body.commands).map((one) => ({ ...one, setId: id })) });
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
      meta: { ...trail(before, patch), ...(body.commands ? { commands: { from: before.items.length, to: body.commands.length } } : {}) },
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

  /** Send the set retained on each board's down/commands; a board offline takes it when it connects (KEHOACH 10.6). */
  async send(id: string, deviceIds: string[], viewer: Pick<Viewer, "userId">): Promise<SentView> {
    const set = await this.held(id);
    const targets = await this.db.device.findMany({
      where: { deviceId: { in: deviceIds }, status: "ACTIVE" },
      select: { deviceId: true, commandsVersion: true },
      orderBy: { deviceId: "asc" },
    });
    const sent: string[] = [];
    for (const target of targets) {
      const payload: CommandSetPayload = {
        version: nextVersion(Date.now(), target.commandsVersion, VERSION_MAX),
        commands: set.items.map((one) => ({ id: one.commandId, text: one.text, ...(one.response ? { response: one.response } : {}) })),
      };
      await this.mqtt.send("commands", target.deviceId, payload);
      await this.db.device.update({
        where: { deviceId: target.deviceId },
        data: { commandSetId: id, commandsVersion: payload.version, commandsSentAt: new Date(), commandsRefusal: null },
      });
      await this.audit.record({
        actorId: viewer.userId,
        action: AUDIT_ACTIONS.COMMAND_SET_SEND,
        subject: AUDIT_SUBJECTS.DEVICE,
        subjectId: target.deviceId,
        meta: { setId: id, name: set.name, version: payload.version },
      });
      await this.devices.republish(target.deviceId);
      sent.push(target.deviceId);
    }
    return { sent };
  }

  /** Send the set again to every board using it that has not taken its latest edit. */
  async sendBehind(id: string, viewer: Viewer): Promise<SentView> {
    const set = await this.held(id);
    const behind = await this.db.device.findMany({
      where: { commandSetId: id, OR: [{ commandsSentAt: null }, { commandsSentAt: { lt: set.updatedAt } }] },
      select: { deviceId: true },
    });
    return this.send(
      id,
      behind.map((one) => one.deviceId),
      viewer,
    );
  }

  private async held(id: string): Promise<Held> {
    const set = await this.db.commandSet.findUnique({
      where: { id },
      include: { items: { orderBy: { position: "asc" } }, _count: { select: { devices: true } } },
    });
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
         AND (d."commandsSentAt" IS NULL OR d."commandsSentAt" < s."updatedAt")
       GROUP BY d."commandSetId"`;
    return new Map(rows.map((one) => [one.setId, Number(one.behind)]));
  }

  private rowOf(set: Held, behind: number): CommandSetRowView {
    return {
      id: set.id,
      name: set.name,
      note: set.note,
      commandCount: set.items.length,
      deviceCount: set._count.devices,
      behindCount: behind,
      updatedAt: set.updatedAt.toISOString(),
    };
  }
}
