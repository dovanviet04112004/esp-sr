import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { speakerRosterSchema } from "../../common/generated/speaker_roster.js";
import { speakerSetSchema, type SpeakerSetPayload } from "../../common/generated/speaker_set.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { nextVersion } from "../commands/command-rules.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import type { SpeakerListDto, SpeakerListSentView } from "./dto/speaker.dto.js";

const VERSION_MAX = speakerSetSchema.shape.version.maxValue ?? Number.MAX_SAFE_INTEGER;

/** The speaker list of one board, sent retained on down/speakers from the list the board last reported (KEHOACH 3.17, 10.6). */
@Injectable()
export class SpeakersService {
  private readonly log = new Logger(SpeakersService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly mqtt: MqttService,
    private readonly audit: AuditService,
  ) {}

  /** Check on or off, rename, remove: people the board does not hold yet come only through a named voice group. */
  async send(deviceId: string, body: SpeakerListDto, viewer: Viewer): Promise<SpeakerListSentView> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { snapshot: { select: { roster: true } } } });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const held = speakerRosterSchema.safeParse(device.snapshot?.roster);
    if (!held.success) {
      throw new ConflictException("SPEAKERS_UNKNOWN");
    }
    const ids = body.speakers.map((one) => one.id);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["speakers"] });
    }
    const known = new Set(held.data.speakers.map((one) => one.id));
    if (ids.some((id) => !known.has(id))) {
      throw new ConflictException("SPEAKER_NEW");
    }
    const list: SpeakerSetPayload = {
      version: nextVersion(Date.now(), held.data.version, VERSION_MAX),
      check: body.check,
      speakers: body.speakers.map((one) => ({ id: one.id, name: one.name.trim() })),
    };
    await this.mqtt.send("speakers", deviceId, list);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DEVICE_SPEAKERS,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
      meta: { version: list.version, check: list.check, kept: ids, removed: [...known].filter((id) => !ids.includes(id)) },
    });
    return { version: list.version, sentAt: new Date().toISOString() };
  }

  /** A board handed to someone else drops every voice it holds and stops checking voices (KEHOACH 10.7); a board away
   *  takes the list kept on down/speakers when it comes back. */
  async forget(deviceId: string): Promise<void> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { snapshot: { select: { roster: true } } } });
    if (!device) {
      return;
    }
    const held = speakerRosterSchema.safeParse(device.snapshot?.roster);
    const list: SpeakerSetPayload = { version: nextVersion(Date.now(), held.success ? held.data.version : null, VERSION_MAX), check: false, speakers: [] };
    await this.db.deviceSnapshot.updateMany({ where: { deviceId }, data: { roster: Prisma.DbNull, rosterAt: null } });
    try {
      await this.mqtt.send("speakers", deviceId, list);
    } catch (error) {
      this.log.warn(`voices of ${deviceId} not dropped: ${(error as Error).message}`);
    }
  }
}
