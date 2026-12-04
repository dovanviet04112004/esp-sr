import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type Rule, type RuleAction } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import type { CreateRuleDto, ListRulesDto, RuleDetailView, RuleView, UpdateRuleDto } from "./dto/rule.dto.js";
import { BOARDLESS_TRIGGERS, RULE_PARAMS } from "./rule-params.js";

const FIRES_SHOWN = 20;
const HELD = {
  createdBy: { select: { id: true, name: true } },
  owner: { select: { id: true, name: true } },
  group: { select: { id: true, name: true } },
} as const;

type Held = Prisma.RuleGetPayload<{ include: typeof HELD }>;

function viewOf(rule: Held, lastFiredAt: Date | null): RuleView {
  return {
    id: rule.id,
    name: rule.name,
    active: rule.active,
    scope: rule.scope,
    group: rule.group,
    owner: rule.owner,
    deviceId: rule.deviceId,
    trigger: rule.trigger,
    params: rule.params as Record<string, unknown>,
    action: rule.action,
    cooldownMin: rule.cooldownMin,
    createdBy: rule.createdBy,
    createdAt: rule.createdAt.toISOString(),
    lastFiredAt: lastFiredAt?.toISOString() ?? null,
  };
}

/** The reminder rules people set (KEHOACH 10.11): a USER's watch their own boards only, CAPTURE is ADMIN's alone. */
@Injectable()
export class RulesService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(viewer: Viewer, query: ListRulesDto): Promise<Page<RuleView>> {
    const term = query.search?.trim();
    const matched = term
      ? (await this.db.$queryRaw<{ id: string }[]>`SELECT r."id" FROM "Rule" r WHERE ${foldedHas(Prisma.sql`r."name"`, term)}`).map((one) => one.id)
      : null;
    const where: Prisma.RuleWhereInput = {
      ...(viewer.role === "USER" ? { createdById: viewer.userId } : {}),
      ...(matched ? { id: { in: matched } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.rule.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: query.skip, take: query.take, include: HELD }),
      this.db.rule.count({ where }),
    ]);
    const last = await this.lastFired(rows.map((one) => one.id));
    return { rows: rows.map((one) => viewOf(one, last.get(one.id) ?? null)), total };
  }

  async get(viewer: Viewer, id: string): Promise<RuleDetailView> {
    const rule = await this.visible(viewer, id);
    const fires = await this.db.ruleFire.findMany({ where: { ruleId: id }, orderBy: [{ firedAt: "desc" }, { id: "desc" }], take: FIRES_SHOWN });
    return {
      ...viewOf(rule, fires[0]?.firedAt ?? null),
      fires: fires.map((one) => ({
        subject: one.subject,
        deviceId: one.deviceId,
        detail: one.detail as Record<string, unknown>,
        firedAt: one.firedAt.toISOString(),
      })),
    };
  }

  async create(viewer: Viewer, body: CreateRuleDto): Promise<RuleDetailView> {
    const params = this.checked(body.trigger, body.params);
    this.allowAction(viewer, body.action, body.trigger);
    const target = await this.target(viewer, body);
    const made = await this.db.rule.create({
      data: {
        name: body.name,
        scope: body.scope,
        ...target,
        trigger: body.trigger,
        params,
        action: body.action,
        cooldownMin: body.cooldownMin,
        createdById: viewer.userId,
      },
    });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.RULE_CREATE,
      subject: AUDIT_SUBJECTS.RULE,
      subjectId: made.id,
      meta: { name: made.name, trigger: made.trigger, scope: made.scope, action: made.action },
    });
    return this.get(viewer, made.id);
  }

  async update(viewer: Viewer, id: string, body: UpdateRuleDto): Promise<RuleDetailView> {
    const rule = await this.editable(viewer, id);
    const params = body.params === undefined ? undefined : this.checked(rule.trigger, body.params);
    if (body.action !== undefined) {
      this.allowAction(viewer, body.action, rule.trigger);
    }
    await this.db.rule.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.active !== undefined ? { active: body.active } : {}),
        ...(params !== undefined ? { params } : {}),
        ...(body.action !== undefined ? { action: body.action } : {}),
        ...(body.cooldownMin !== undefined ? { cooldownMin: body.cooldownMin } : {}),
      },
    });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.RULE_UPDATE,
      subject: AUDIT_SUBJECTS.RULE,
      subjectId: id,
      meta: { ...body, params: body.params as Prisma.InputJsonValue | undefined } as Prisma.InputJsonObject,
    });
    return this.get(viewer, id);
  }

  async remove(viewer: Viewer, id: string): Promise<void> {
    const rule = await this.editable(viewer, id);
    await this.db.rule.delete({ where: { id } });
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.RULE_DELETE,
      subject: AUDIT_SUBJECTS.RULE,
      subjectId: id,
      meta: { name: rule.name, trigger: rule.trigger },
    });
  }

  private checked(trigger: Rule["trigger"], params: Record<string, unknown>): Prisma.InputJsonObject {
    const parsed = RULE_PARAMS[trigger].safeParse(params);
    if (!parsed.success) {
      throw new BadRequestException({ message: "PARAMS_INVALID", fields: [...new Set(parsed.error.issues.map((one) => String(one.path[0] ?? "params")))] });
    }
    return parsed.data as Prisma.InputJsonObject;
  }

  // An order to a board runs unwatched on every board in scope, and a rule about jobs has no board to order.
  private allowAction(viewer: Viewer, action: RuleAction, trigger: Rule["trigger"]): void {
    if (action !== "CAPTURE") {
      return;
    }
    if (viewer.role !== "ADMIN") {
      throw new ForbiddenException("ACTION_NOT_ALLOWED");
    }
    if (BOARDLESS_TRIGGERS.includes(trigger)) {
      throw new BadRequestException("ACTION_NEEDS_BOARD");
    }
  }

  private async target(
    viewer: Viewer,
    { scope, trigger, groupId, ownerId, deviceId }: Pick<CreateRuleDto, "scope" | "trigger" | "groupId" | "ownerId" | "deviceId">,
  ): Promise<{ groupId: string | null; ownerId: string | null; deviceId: string | null }> {
    const staff = viewer.role !== "USER";
    const none = { groupId: null, ownerId: null, deviceId: null };
    if (BOARDLESS_TRIGGERS.includes(trigger) && scope !== "ALL") {
      throw new BadRequestException("SCOPE_NOT_ALLOWED");
    }
    if ((scope === "ALL" || scope === "GROUP") && !staff) {
      throw new ForbiddenException("SCOPE_NOT_ALLOWED");
    }
    if (scope === "ALL") {
      return none;
    }
    if (scope === "GROUP") {
      if (!groupId || (await this.db.deviceGroup.count({ where: { id: groupId } })) === 0) {
        throw new NotFoundException("GROUP_NOT_FOUND");
      }
      return { ...none, groupId };
    }
    if (scope === "OWNER") {
      const owner = staff ? ownerId : viewer.userId;
      if (!owner || (await this.db.user.count({ where: { id: owner } })) === 0) {
        throw new NotFoundException("OWNER_NOT_FOUND");
      }
      return { ...none, ownerId: owner };
    }
    const device = deviceId ? await this.db.device.findUnique({ where: { deviceId }, select: { ownerId: true, status: true } }) : null;
    // Another person's board answers as missing to an end user, as it does everywhere (KEHOACH 10.4).
    if (!device || device.status !== "ACTIVE" || (!staff && device.ownerId !== viewer.userId)) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    return { ...none, deviceId: deviceId ?? null };
  }

  private async visible(viewer: Viewer, id: string): Promise<Held> {
    const rule = await this.db.rule.findUnique({ where: { id }, include: HELD });
    if (!rule || (viewer.role === "USER" && rule.createdById !== viewer.userId)) {
      throw new NotFoundException("RULE_NOT_FOUND");
    }
    return rule;
  }

  // A rule is its setter's; ADMIN may change any.
  private async editable(viewer: Viewer, id: string): Promise<Held> {
    const rule = await this.visible(viewer, id);
    if (viewer.role !== "ADMIN" && rule.createdById !== viewer.userId) {
      throw new ForbiddenException("RULE_NOT_YOURS");
    }
    return rule;
  }

  private async lastFired(ids: string[]): Promise<Map<string, Date>> {
    if (ids.length === 0) {
      return new Map();
    }
    const rows = await this.db.ruleFire.groupBy({ by: ["ruleId"], where: { ruleId: { in: ids } }, _max: { firedAt: true } });
    return new Map(rows.flatMap((one) => (one._max.firedAt ? [[one.ruleId, one._max.firedAt] as const] : [])));
  }
}
