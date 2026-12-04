import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type User } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { AuthService } from "../auth/auth.service.js";
import { normalEmail } from "../auth/auth.types.js";
import { hashPassword } from "../auth/password.js";
import type { CreateUserDto, ListUsersDto, SetPasswordDto, UpdateUserDto, UserCountsView, UserView } from "./dto/user.dto.js";

const UNIQUE_VIOLATION = "P2002";
const OWNED = { _count: { select: { devices: true } } } as const;

type Held = User & { _count: { devices: number } };

function viewOf(user: Held): UserView {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt.toISOString(),
    deviceCount: user._count.devices,
  };
}

@Injectable()
export class UsersService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  /** One page of accounts, open ones first, matched and filtered in SQL (KEHOACH 10.12). */
  async list(query: ListUsersDto): Promise<Page<UserView>> {
    const term = query.search?.trim();
    const named = term
      ? (
          await this.db.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "User" WHERE ${foldedHas(Prisma.sql`"name"`, term)} OR ${codeHas(Prisma.sql`"email"`, term)}`
        ).map((one) => one.id)
      : null;
    const where: Prisma.UserWhereInput = {
      AND: [
        query.role ? { role: query.role } : {},
        query.state ? { active: query.state === "active" } : {},
        named ? { id: { in: named } } : {},
      ],
    };
    const [rows, found] = await Promise.all([
      this.db.user.findMany({
        where,
        orderBy: [{ active: "desc" }, { email: "asc" }],
        skip: query.skip,
        take: query.take,
        include: OWNED,
      }),
      this.db.user.count({ where, take: COUNT_CEILING + 1 }),
    ]);
    return { rows: rows.map(viewOf), ...countedTo(found) };
  }

  /** How many accounts hold each role and how many are open, for the filter's choices. */
  async counts(): Promise<UserCountsView> {
    const grouped = await this.db.user.groupBy({ by: ["role", "active"], _count: { _all: true } });
    const counts: UserCountsView = { all: 0, ADMIN: 0, ENGINEER: 0, USER: 0, active: 0, locked: 0 };
    for (const row of grouped) {
      counts.all += row._count._all;
      counts[row.role] += row._count._all;
      counts[row.active ? "active" : "locked"] += row._count._all;
    }
    return counts;
  }

  async create(body: CreateUserDto, viewer: Viewer): Promise<UserView> {
    try {
      const user = await this.db.user.create({
        data: {
          email: normalEmail(body.email),
          name: body.name.trim(),
          role: body.role,
          passwordHash: await hashPassword(body.password),
        },
        include: OWNED,
      });
      await this.audit.record({
        actorId: viewer.userId,
        action: AUDIT_ACTIONS.USER_CREATE,
        subject: AUDIT_SUBJECTS.USER,
        subjectId: user.id,
        meta: { email: user.email, role: user.role },
      });
      return viewOf(user);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION) {
        throw new ConflictException("EMAIL_TAKEN");
      }
      throw error;
    }
  }

  async update(id: string, patch: UpdateUserDto, viewer: Viewer): Promise<UserView> {
    const before = await this.found(id);
    const demoted = patch.role !== undefined && patch.role !== "ADMIN";
    if (before.role === "ADMIN" && before.active && (demoted || patch.active === false)) {
      await this.keepAnAdmin(id);
    }
    const user = await this.db.user.update({
      where: { id },
      data: { name: patch.name?.trim(), role: patch.role, active: patch.active },
      include: OWNED,
    });
    // A token outlives its role: a new role or a lock takes effect now, not when the token runs out.
    if (user.role !== before.role || user.active !== before.active) {
      await this.auth.closeAll(id);
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.USER_UPDATE,
      subject: AUDIT_SUBJECTS.USER,
      subjectId: id,
      meta: trail(before, { name: patch.name?.trim(), role: patch.role, active: patch.active }),
    });
    return viewOf(user);
  }

  async setPassword(id: string, body: SetPasswordDto, viewer: Viewer): Promise<void> {
    await this.found(id);
    await this.db.user.update({ where: { id }, data: { passwordHash: await hashPassword(body.password) } });
    await this.auth.closeAll(id);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.USER_PASSWORD,
      subject: AUDIT_SUBJECTS.USER,
      subjectId: id,
    });
  }

  private async found(id: string): Promise<User> {
    const user = await this.db.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException("USER_NOT_FOUND");
    }
    return user;
  }

  // Locking out the last active ADMIN would leave nobody able to open an account again.
  private async keepAnAdmin(leaving: string): Promise<void> {
    const others = await this.db.user.count({ where: { role: "ADMIN", active: true, id: { not: leaving } } });
    if (others === 0) {
      throw new ConflictException("LAST_ADMIN");
    }
  }
}
