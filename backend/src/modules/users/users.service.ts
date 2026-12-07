import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type Role, type User } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { addressGaps, addressOf, type AddressCodes } from "../../common/places.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService, trail } from "../audit/audit.service.js";
import { AuthService, seenAs } from "../auth/auth.service.js";
import { contactGaps, normalEmail, normalPhone } from "../auth/auth.types.js";
import type { MeView } from "../auth/dto/auth.dto.js";
import { hashPassword } from "../auth/password.js";
import type { CreateUserDto, ListUsersDto, SetPasswordDto, UpdateOwnDto, UpdateUserDto, UserCountsView, UserView } from "./dto/user.dto.js";

const UNIQUE_VIOLATION = "P2002";
const OWNED = { _count: { select: { devices: true } } } as const;
// The trail says an address moved, never what it says (KEHOACH 10.14).
const HIDDEN = "•••";
const NO_ADDRESS: AddressCodes = { provinceCode: null, wardCode: null, addressLine: null };

type Held = User & { _count: { devices: number } };
type Names = { email: string | null; phone: string | null };
type Taken = "EMAIL_TAKEN" | "PHONE_TAKEN";

/** A new account as every door hands it over; the phone comes spelled by asPhone already. */
export interface Opening extends Partial<AddressCodes> {
  name: string;
  role: Role;
  password: string;
  email?: string | null;
  phone?: string | null;
}

function viewOf(user: Held): UserView {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    provinceCode: user.provinceCode,
    wardCode: user.wardCode,
    addressLine: user.addressLine,
    address: addressOf(user),
    name: user.name,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt.toISOString(),
    deviceCount: user._count.devices,
  };
}

function addressMove(before: AddressCodes, after: AddressCodes): Prisma.InputJsonObject {
  const moved = (["provinceCode", "wardCode", "addressLine"] as const).some((part) => before[part] !== after[part]);
  return moved ? { address: { from: before.wardCode && HIDDEN, to: after.wardCode && HIDDEN } } : {};
}

function addressFrom(patch: Partial<AddressCodes>, before: AddressCodes): AddressCodes {
  return {
    provinceCode: patch.provinceCode === undefined ? before.provinceCode : patch.provinceCode,
    wardCode: patch.wardCode === undefined ? before.wardCode : patch.wardCode,
    addressLine: patch.addressLine === undefined ? before.addressLine : patch.addressLine,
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
    const digits = term ? normalPhone(term) : "";
    const named = term
      ? (
          await this.db.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "User"
             WHERE ${foldedHas(Prisma.sql`"name"`, term)}
                OR ${codeHas(Prisma.sql`coalesce("email", '')`, term)}
                OR ${digits ? codeHas(Prisma.sql`coalesce("phone", '')`, digits) : Prisma.sql`FALSE`}`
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
        orderBy: [{ active: "desc" }, { name: "asc" }, { id: "asc" }],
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
    return viewOf(await this.open(body, viewer.userId));
  }

  /** Open an account from either door: an ADMIN's form, or a claim link's sign-up, where the new account is its own actor. */
  async open(fields: Opening, actorId: string | null, via?: string): Promise<Held> {
    const names = { email: fields.email ? normalEmail(fields.email) : null, phone: fields.phone ?? null };
    const address = addressFrom(fields, NO_ADDRESS);
    this.checked(fields.role, names, address);
    await this.free(names);
    let user: Held;
    try {
      user = await this.db.user.create({
        data: {
          ...names,
          ...address,
          name: fields.name.trim(),
          role: fields.role,
          passwordHash: await hashPassword(fields.password),
        },
        include: OWNED,
      });
    } catch (error) {
      throw await this.taken(error, names);
    }
    await this.audit.record({
      actorId: actorId ?? user.id,
      action: AUDIT_ACTIONS.USER_CREATE,
      subject: AUDIT_SUBJECTS.USER,
      subjectId: user.id,
      meta: { ...names, role: user.role, ...(via ? { via } : {}) },
    });
    return user;
  }

  async update(id: string, patch: UpdateUserDto, viewer: Viewer): Promise<UserView> {
    const before = await this.found(id);
    const demoted = patch.role !== undefined && patch.role !== "ADMIN";
    if (before.role === "ADMIN" && before.active && (demoted || patch.active === false)) {
      await this.keepAnAdmin(id);
    }
    const user = await this.change(before, patch, viewer.userId);
    // A token outlives its role: a new role or a lock takes effect now, not when the token runs out.
    if (user.role !== before.role || user.active !== before.active) {
      await this.auth.closeAll(id);
    }
    if (before.active && !user.active) {
      await this.db.pushSubscription.deleteMany({ where: { userId: id } });
    }
    return viewOf(user);
  }

  /** One's own name and contact from the /me page; role and lock stay with an ADMIN. */
  async updateOwn(viewer: Viewer, patch: UpdateOwnDto): Promise<MeView> {
    return seenAs(await this.change(await this.found(viewer.userId), patch, viewer.userId));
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

  private async change(before: User, patch: UpdateUserDto, actorId: string): Promise<Held> {
    const names = {
      email: patch.email === undefined ? before.email : patch.email && normalEmail(patch.email),
      phone: patch.phone === undefined ? before.phone : patch.phone,
    };
    const address = addressFrom(patch, before);
    this.checked(patch.role ?? before.role, names, address);
    await this.free({ email: names.email === before.email ? null : names.email, phone: names.phone === before.phone ? null : names.phone }, before.id);
    const fields = { name: patch.name?.trim(), role: patch.role, active: patch.active, ...names };
    let user: Held;
    try {
      user = await this.db.user.update({ where: { id: before.id }, data: { ...fields, ...address }, include: OWNED });
    } catch (error) {
      throw await this.taken(error, names, before.id);
    }
    await this.audit.record({
      actorId,
      action: AUDIT_ACTIONS.USER_UPDATE,
      subject: AUDIT_SUBJECTS.USER,
      subjectId: before.id,
      meta: { ...trail(before, fields), ...addressMove(before, address) },
    });
    return user;
  }

  private checked(role: Role, names: Names, address: AddressCodes): void {
    const fields = [...contactGaps(role, names.email, names.phone), ...addressGaps(address)];
    if (fields.length > 0) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields });
    }
  }

  // A name another account holds answers with the field it clashes on, so the form can say which.
  private async clash(names: Names, except?: string): Promise<Taken | null> {
    const either = [...(names.email ? [{ email: names.email }] : []), ...(names.phone ? [{ phone: names.phone }] : [])];
    if (either.length === 0) {
      return null;
    }
    const held = await this.db.user.findFirst({ where: { OR: either, ...(except ? { NOT: { id: except } } : {}) }, select: { email: true } });
    if (!held) {
      return null;
    }
    return names.email !== null && held.email === names.email ? "EMAIL_TAKEN" : "PHONE_TAKEN";
  }

  private async free(names: Names, except?: string): Promise<void> {
    const taken = await this.clash(names, except);
    if (taken) {
      throw new ConflictException(taken);
    }
  }

  // Two doors racing on one name pass the check above together; the unique index stops the second.
  private async taken(error: unknown, names: Names, except?: string): Promise<unknown> {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION) {
      return new ConflictException((await this.clash(names, except)) ?? "EMAIL_TAKEN");
    }
    return error;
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
