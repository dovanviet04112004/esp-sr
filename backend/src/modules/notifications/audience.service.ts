import { Injectable } from "@nestjs/common";
import type { NoticeKind } from "@prisma/client";

import { PrismaService } from "../../database/prisma.service.js";
import { NOTICE_KINDS } from "./notice-kinds.js";

/** What a notice's audience is read from: the board it is about and who started its job. */
export interface Reach {
  deviceId?: string | null;
  creatorId?: string | null;
}

/** Who a kind reaches now (KEHOACH 10.11): open accounts of its roles, the USER who owns its board, and its job's starter
 *  while they still hold a staff role. One function, so an item seated at open and one regrouped later agree. */
@Injectable()
export class AudienceService {
  constructor(private readonly db: PrismaService) {}

  async of(kind: NoticeKind, reach: Reach): Promise<string[]> {
    const { receivers } = NOTICE_KINDS[kind];
    const found = new Set<string>();
    if (receivers.roles.length > 0) {
      const staff = await this.db.user.findMany({ where: { active: true, role: { in: [...receivers.roles] } }, select: { id: true } });
      staff.forEach((one) => found.add(one.id));
    }
    if (receivers.owner && reach.deviceId) {
      const device = await this.db.device.findUnique({
        where: { deviceId: reach.deviceId },
        select: { status: true, owner: { select: { id: true, active: true, role: true } } },
      });
      if (device?.status === "ACTIVE" && device.owner?.active && device.owner.role === "USER") {
        found.add(device.owner.id);
      }
    }
    if (receivers.creator && reach.creatorId) {
      const creator = await this.db.user.findUnique({ where: { id: reach.creatorId }, select: { active: true, role: true } });
      if (creator?.active && creator.role !== "USER") {
        found.add(reach.creatorId);
      }
    }
    return [...found];
  }
}
