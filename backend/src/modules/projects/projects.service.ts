import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import type { Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { CommandsService } from "../commands/commands.service.js";
import { DEVICE_ACCEPTED, type DeviceAccepted } from "../devices/devices.feed.js";
import { DevicesService } from "../devices/devices.service.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import type { ProjectAppliedView, ProjectView, UpdateProjectDto } from "./dto/project.dto.js";

const SHOWN = { commandSet: { select: { id: true, name: true } } } as const;

type Shown = Prisma.ProjectGetPayload<{ include: typeof SHOWN }>;
type Counts = Pick<ProjectView, "boards" | "online" | "pending" | "update">;

/** Product lines (KEHOACH 10.6): their counts, their defaults, and those defaults sent to a board as it is taken in. */
@Injectable()
export class ProjectsService {
  private readonly log = new Logger(ProjectsService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly mqtt: MqttService,
    private readonly commands: CommandsService,
    private readonly devices: DevicesService,
  ) {}

  /** Every project by name, with its boards counted the way the Devices list counts them. */
  async list(): Promise<ProjectView[]> {
    const [projects, grouped, behind] = await Promise.all([
      this.db.project.findMany({ orderBy: [{ name: "asc" }, { key: "asc" }], include: SHOWN }),
      this.db.device.groupBy({ by: ["projectId", "status", "online"], where: { projectId: { not: null } }, _count: { _all: true } }),
      this.devices.behind().then((ids) =>
        this.db.device.groupBy({ by: ["projectId"], where: { id: { in: ids }, projectId: { not: null } }, _count: { _all: true } }),
      ),
    ]);
    const counted = new Map<string, Counts>(projects.map((one) => [one.id, { boards: 0, online: 0, pending: 0, update: 0 }]));
    for (const row of grouped) {
      const counts = row.projectId === null ? undefined : counted.get(row.projectId);
      if (counts) {
        counts.boards += row._count._all;
        counts.online += row.status === "ACTIVE" && row.online ? row._count._all : 0;
        counts.pending += row.status === "PENDING" ? row._count._all : 0;
      }
    }
    for (const row of behind) {
      const counts = row.projectId === null ? undefined : counted.get(row.projectId);
      if (counts) {
        counts.update = row._count._all;
      }
    }
    return projects.map((project) => this.viewOf(project, counted.get(project.id) ?? { boards: 0, online: 0, pending: 0, update: 0 }));
  }

  async update(id: string, patch: UpdateProjectDto, viewer: Viewer): Promise<ProjectView> {
    const before = await this.db.project.findUnique({ where: { id } });
    if (!before) {
      throw new NotFoundException("PROJECT_NOT_FOUND");
    }
    if (patch.commandSetId && !(await this.db.commandSet.count({ where: { id: patch.commandSetId } }))) {
      throw new BadRequestException("COMMAND_SET_NOT_FOUND");
    }
    const data = {
      name: patch.name?.trim(),
      description: patch.description === null ? null : patch.description?.trim(),
      board: patch.board,
      chip: patch.chip,
      commandSetId: patch.commandSetId,
      volumePercent: patch.volumePercent,
    };
    await this.db.project.update({ where: { id }, data });
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.PROJECT_UPDATE, subject: AUDIT_SUBJECTS.PROJECT, subjectId: id, meta: trail(before, data) });
    const [view] = (await this.list()).filter((one) => one.id === id);
    if (!view) {
      throw new NotFoundException("PROJECT_NOT_FOUND");
    }
    return view;
  }

  /** Send the project's defaults again to every board taken into it, as after an edit of those defaults. */
  async apply(id: string, viewer: Viewer): Promise<ProjectAppliedView> {
    const project = await this.db.project.findUnique({ where: { id } });
    if (!project) {
      throw new NotFoundException("PROJECT_NOT_FOUND");
    }
    const boards = await this.db.device.findMany({ where: { projectId: id, status: "ACTIVE" }, select: { deviceId: true }, orderBy: { deviceId: "asc" } });
    const applied = await this.send(project, boards.map((one) => one.deviceId), viewer.userId);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.PROJECT_APPLY,
      subject: AUDIT_SUBJECTS.PROJECT,
      subjectId: id,
      meta: { commands: applied.commands.length, volume: applied.volume.length, offline: applied.offline.length },
    });
    return applied;
  }

  /** A board just taken in gets its project's defaults at once (KEHOACH 10.6). */
  @OnEvent(DEVICE_ACCEPTED)
  async onAccepted(event: DeviceAccepted): Promise<void> {
    const device = await this.db.device.findUnique({ where: { deviceId: event.deviceId }, select: { project: true } });
    if (device?.project) {
      await this.send(device.project, [event.deviceId], event.actorId);
    }
  }

  // The command set goes retained, so a board offline takes it on its return; the volume goes on down/cmd, kept for nobody.
  private async send(project: { commandSetId: string | null; volumePercent: number | null }, deviceIds: string[], actorId: string): Promise<ProjectAppliedView> {
    const applied: ProjectAppliedView = { commands: [], volume: [], offline: [] };
    if (deviceIds.length === 0) {
      return applied;
    }
    if (project.commandSetId) {
      try {
        applied.commands = (await this.commands.send(project.commandSetId, deviceIds, { userId: actorId })).sent;
      } catch (error) {
        this.log.warn(`project command set not sent: ${(error as Error).message}`);
      }
    }
    if (project.volumePercent !== null) {
      const boards = await this.db.device.findMany({ where: { deviceId: { in: deviceIds } }, select: { deviceId: true, online: true } });
      for (const board of boards) {
        if (!board.online) {
          applied.offline.push(board.deviceId);
          continue;
        }
        try {
          await this.mqtt.send("cmd", board.deviceId, { op: "SET_CONFIG", key: "speak/volume", value: project.volumePercent });
        } catch (error) {
          this.log.warn(`${board.deviceId}: project volume not sent: ${(error as Error).message}`);
          applied.offline.push(board.deviceId);
          continue;
        }
        await this.audit.record({
          actorId,
          action: AUDIT_ACTIONS.DEVICE_VOLUME,
          subject: AUDIT_SUBJECTS.DEVICE,
          subjectId: board.deviceId,
          meta: { value: project.volumePercent, project: true },
        });
        applied.volume.push(board.deviceId);
      }
    }
    return applied;
  }

  private viewOf(project: Shown, counts: Counts): ProjectView {
    return {
      id: project.id,
      key: project.key,
      name: project.name,
      description: project.description,
      board: project.board,
      chip: project.chip,
      commandSet: project.commandSet,
      volumePercent: project.volumePercent,
      ...counts,
    };
  }
}
