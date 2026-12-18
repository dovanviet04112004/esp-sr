import { Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { ENROL_PASSAGES } from "../../common/generated/enrol.js";
import type { EnrolTextPayload } from "../../common/generated/enrol_text.js";
import type { StatusPayload } from "../../common/generated/status.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import type { PassagesView } from "./dto/passage.dto.js";

const MS_PER_S = 1000;

/** The passages a person reads on their board's page to enrol their voice (KEHOACH 10.18): the PASSAGE phrases in use, in
 *  reading order, made once from contracts/enrol/vi.json, edited on the web, and sent to every board as a retained
 *  down/enrol when they change and when a board comes online, since the broker may have dropped the kept copy. */
@Injectable()
export class PassagesService implements OnApplicationBootstrap {
  private readonly log = new Logger(PassagesService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly mqtt: MqttService,
    private readonly audit: AuditService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if ((await this.db.phrase.count({ where: { kind: "PASSAGE", active: true } })) === 0) {
      await this.write([...ENROL_PASSAGES]);
    }
  }

  async current(): Promise<PassagesView> {
    const rows = await this.db.phrase.findMany({
      where: { kind: "PASSAGE", active: true },
      orderBy: { position: "asc" },
      select: { id: true, text: true, updatedAt: true },
    });
    const updatedAt = rows.reduce<Date | null>((last, one) => (!last || one.updatedAt > last ? one.updatedAt : last), null);
    return { rows: rows.map(({ id, text }) => ({ id, text })), updatedAt: updatedAt?.toISOString() ?? null };
  }

  /** Put texts in place of the passages, in order: a text already a passage keeps its phrase and samples, the rest are
   *  new, and the ones left out switch off and keep theirs. Every board is sent the new passages. */
  async replace(texts: string[], viewer: Viewer): Promise<PassagesView> {
    const before = await this.current();
    await this.write(texts);
    const after = await this.current();
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.PASSAGES_UPDATE,
      subject: AUDIT_SUBJECTS.PHRASE,
      subjectId: after.rows[0]?.id ?? null,
      meta: { before: before.rows.map((one) => one.text), after: after.rows.map((one) => one.text) },
    });
    await this.sendAll();
    return after;
  }

  /** A board that comes online gets the passages again; the broker's kept copy at start counts, as for its clock. */
  @OnEvent(BOARD_EVENT.status)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    if (message.payload.state === "ONLINE") {
      await this.sendTo(message.deviceId, await this.payload());
    }
  }

  private async write(texts: string[]): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('phrases:passages'))`;
      await tx.phrase.updateMany({ where: { kind: "PASSAGE", active: true }, data: { active: false } });
      for (const [at, text] of texts.entries()) {
        await tx.phrase.upsert({
          where: { kind_text: { kind: "PASSAGE", text } },
          update: { active: true, position: at + 1 },
          create: { kind: "PASSAGE", text, position: at + 1 },
        });
      }
    });
  }

  // The version is the last edit's second, so a board can tell a newer set of passages from the one it holds.
  private async payload(): Promise<EnrolTextPayload | null> {
    const { rows, updatedAt } = await this.current();
    if (rows.length === 0 || !updatedAt) {
      return null;
    }
    return { version: Math.max(1, Math.floor(new Date(updatedAt).getTime() / MS_PER_S)), passages: rows.map((one) => one.text) };
  }

  private async sendAll(): Promise<void> {
    const payload = await this.payload();
    const boards = await this.db.device.findMany({ where: { status: "ACTIVE" }, select: { deviceId: true } });
    for (const { deviceId } of boards) {
      await this.sendTo(deviceId, payload);
    }
  }

  private async sendTo(deviceId: string, payload: EnrolTextPayload | null): Promise<void> {
    if (!payload) {
      return;
    }
    try {
      await this.mqtt.send("enrol", deviceId, payload);
    } catch (error) {
      this.log.warn(`${deviceId}: passages not sent: ${(error as Error).message}`);
    }
  }
}
