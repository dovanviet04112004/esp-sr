import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import type { CreateGroupDto, GroupMembersView, GroupView } from "./dto/group.dto.js";

const COUNTS = { _count: { select: { members: true, rules: true } } } as const;

type Counted = Prisma.DeviceGroupGetPayload<{ include: typeof COUNTS }>;

function viewOf(group: Counted): GroupView {
  return { id: group.id, name: group.name, boards: group._count.members, rules: group._count.rules };
}

/** Board groups, made by picking rows on the device list (KEHOACH 10.5): a rollout's target and a rule's scope. */
@Injectable()
export class GroupsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<GroupView[]> {
    const rows = await this.db.deviceGroup.findMany({ orderBy: { name: "asc" }, include: COUNTS });
    return rows.map(viewOf);
  }

  async create(viewer: Viewer, body: CreateGroupDto): Promise<GroupView> {
    const known = body.deviceIds?.length ? await this.known(body.deviceIds) : [];
    let made: Counted;
    try {
      made = await this.db.deviceGroup.create({
        data: { name: body.name, createdById: viewer.userId, members: { create: known.map((deviceId) => ({ deviceId })) } },
        include: COUNTS,
      });
    } catch (error) {
      throw this.taken(error);
    }
    await this.record(viewer, AUDIT_ACTIONS.GROUP_CREATE, made.id, { name: made.name, deviceIds: known });
    return viewOf(made);
  }

  async rename(viewer: Viewer, id: string, name: string): Promise<GroupView> {
    const held = await this.found(id);
    let renamed: Counted;
    try {
      renamed = await this.db.deviceGroup.update({ where: { id }, data: { name }, include: COUNTS });
    } catch (error) {
      throw this.taken(error);
    }
    await this.record(viewer, AUDIT_ACTIONS.GROUP_UPDATE, id, { from: held.name, to: name });
    return viewOf(renamed);
  }

  async remove(viewer: Viewer, id: string): Promise<void> {
    const held = await this.found(id);
    if (held._count.rules > 0) {
      throw new ConflictException("GROUP_IN_USE");
    }
    await this.db.deviceGroup.delete({ where: { id } });
    await this.record(viewer, AUDIT_ACTIONS.GROUP_DELETE, id, { name: held.name, boards: held._count.members });
  }

  /** Put boards in a group; one already in it, or not in the registry, is passed over. */
  async add(viewer: Viewer, id: string, deviceIds: string[]): Promise<GroupMembersView> {
    await this.found(id);
    const known = await this.known(deviceIds);
    const added = await this.db.deviceGroupMember.createMany({ data: known.map((deviceId) => ({ groupId: id, deviceId })), skipDuplicates: true });
    await this.record(viewer, AUDIT_ACTIONS.GROUP_MEMBERS, id, { added: known });
    return { group: viewOf(await this.found(id)), changed: added.count };
  }

  async drop(viewer: Viewer, id: string, deviceIds: string[]): Promise<GroupMembersView> {
    await this.found(id);
    const dropped = await this.db.deviceGroupMember.deleteMany({ where: { groupId: id, deviceId: { in: deviceIds } } });
    await this.record(viewer, AUDIT_ACTIONS.GROUP_MEMBERS, id, { removed: deviceIds });
    return { group: viewOf(await this.found(id)), changed: dropped.count };
  }

  private async found(id: string): Promise<Counted> {
    const group = await this.db.deviceGroup.findUnique({ where: { id }, include: COUNTS });
    if (!group) {
      throw new NotFoundException("GROUP_NOT_FOUND");
    }
    return group;
  }

  private async known(deviceIds: string[]): Promise<string[]> {
    const rows = await this.db.device.findMany({ where: { deviceId: { in: [...new Set(deviceIds)] } }, select: { deviceId: true } });
    return rows.map((one) => one.deviceId);
  }

  private taken(error: unknown): unknown {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" ? new ConflictException("GROUP_NAME_TAKEN") : error;
  }

  private record(viewer: Viewer, action: (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS], id: string, meta: Prisma.InputJsonObject): Promise<void> {
    return this.audit.record({ actorId: viewer.userId, action, subject: AUDIT_SUBJECTS.GROUP, subjectId: id, meta });
  }
}
