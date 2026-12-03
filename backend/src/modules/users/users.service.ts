import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type User } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { AuthService } from "../auth/auth.service.js";
import { normalEmail } from "../auth/auth.types.js";
import { hashPassword } from "../auth/password.js";
import type { CreateUserDto, SetPasswordDto, UpdateUserDto, UserView } from "./dto/user.dto.js";

const UNIQUE_VIOLATION = "P2002";

function viewOf(user: User): UserView {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt.toISOString(),
  };
}

@Injectable()
export class UsersService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<UserView[]> {
    const users = await this.db.user.findMany({ orderBy: [{ active: "desc" }, { email: "asc" }] });
    return users.map(viewOf);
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
