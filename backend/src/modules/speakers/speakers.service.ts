import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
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
import { RegistryService } from "./registry.service.js";

const VERSION_MAX = speakerSetSchema.shape.version.maxValue ?? Number.MAX_SAFE_INTEGER;
// speaker_set's bounds: a board's slot holds a three-digit code and a 31-character name (KEHOACH 6.2).
const ROSTER_ID = /^spk_[0-9]{3,5}$/;
const ROSTER_NAME_MAX = 31;
/** Told with a board's deviceId once its people changed from the web's Người nói card, for the work it holds. */
export const PEOPLE_CHANGED = "board.people_changed";

/** The speaker list of one board, sent retained on down/speakers from the list the board last reported (KEHOACH 3.17, 10.6). */
@Injectable()
export class SpeakersService {
  private readonly log = new Logger(SpeakersService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly mqtt: MqttService,
    private readonly audit: AuditService,
    private readonly bus: EventEmitter2,
    private readonly registry: RegistryService,
  ) {}

  /** Send an owned board its voice check list: its people whose SPEAKER_ID consent holds, the check as the board holds
   *  it unless check names another (KEHOACH 10.6). A board with no owner keeps the list the host tools sent. */
  async sendPeople(deviceId: string, check?: boolean): Promise<SpeakerSetPayload | null> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { ownerId: true, snapshot: { select: { roster: true } } } });
    if (!device?.ownerId) {
      return null;
    }
    const held = speakerRosterSchema.safeParse(device.snapshot?.roster);
    const list: SpeakerSetPayload = {
      version: nextVersion(Date.now(), held.success ? held.data.version : null, VERSION_MAX),
      check: check ?? (held.success ? held.data.check : false),
      speakers: (await this.voices(deviceId)).map((one) => ({ id: one.code, name: one.name.slice(0, ROSTER_NAME_MAX) })),
    };
    try {
      await this.mqtt.send("speakers", deviceId, list);
    } catch (error) {
      this.log.warn(`voice check list of ${deviceId} not sent: ${(error as Error).message}`);
    }
    return list;
  }

  /** Check on or off, rename, remove: on an owned board a rename or a removal is one of its people's, and new people come
   *  only from the board's page; on a board with no owner, people it does not hold come only through a named voice group. */
  async send(deviceId: string, body: SpeakerListDto, viewer: Viewer): Promise<SpeakerListSentView> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { ownerId: true, snapshot: { select: { roster: true } } } });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (device.ownerId) {
      return this.sendOwned(deviceId, body, viewer);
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

  // An owned board's people the voice check list holds: a code a slot takes, a name, and a SPEAKER_ID consent (KEHOACH 10.6).
  private async voices(deviceId: string): Promise<{ id: string; code: string; name: string }[]> {
    const people = await this.db.deviceRecorder.findMany({
      where: { deviceId, removedAt: null, speaker: { erasedAt: null } },
      orderBy: [{ addedAt: "asc" }, { speakerId: "asc" }],
      select: { speaker: { select: { id: true, code: true, name: true } } },
    });
    const purposes = await this.registry.purposesOf(people.map(({ speaker }) => speaker.id));
    return people.flatMap(({ speaker: { id, code, name } }) =>
      name !== null && ROSTER_ID.test(code) && purposes.get(id)?.has("SPEAKER_ID") ? [{ id, code, name }] : [],
    );
  }

  /** The web's Người nói card on an owned board: renames and removals change the board's people, then the list goes down. */
  private async sendOwned(deviceId: string, body: SpeakerListDto, viewer: Viewer): Promise<SpeakerListSentView> {
    const byCode = new Map((await this.voices(deviceId)).map((one) => [one.code, one]));
    const ids = body.speakers.map((one) => one.id);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["speakers"] });
    }
    if (ids.some((id) => !byCode.has(id))) {
      throw new ConflictException("SPEAKER_NEW");
    }
    const renamed: string[] = [];
    for (const one of body.speakers) {
      const speaker = byCode.get(one.id);
      if (speaker && speaker.name !== one.name.trim()) {
        await this.db.speaker.update({ where: { id: speaker.id }, data: { name: one.name.trim() } });
        renamed.push(speaker.id);
      }
    }
    const removed = [...byCode.values()].filter((speaker) => !ids.includes(speaker.code));
    for (const speaker of removed) {
      const now = new Date();
      await this.db.deviceRecorder.updateMany({ where: { deviceId, speakerId: speaker.id, removedAt: null }, data: { removedAt: now } });
      await this.db.recordingSession.updateMany({ where: { deviceId, speakerId: speaker.id, source: "BOARD", closedAt: null }, data: { closedAt: now } });
    }
    const list = await this.sendPeople(deviceId, body.check);
    await this.bus.emitAsync(PEOPLE_CHANGED, deviceId);
    // A speaker is one person wherever they record: a rename reaches the other boards listing them too.
    const elsewhere = await this.db.deviceRecorder.findMany({
      where: { speakerId: { in: renamed }, deviceId: { not: deviceId }, removedAt: null },
      select: { deviceId: true },
      distinct: ["deviceId"],
    });
    for (const { deviceId: other } of elsewhere) {
      await this.sendPeople(other);
      await this.bus.emitAsync(PEOPLE_CHANGED, other);
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.DEVICE_SPEAKERS,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: deviceId,
      meta: { version: list?.version ?? null, check: body.check, kept: ids, removed: removed.map((one) => one.code) },
    });
    return { version: list?.version ?? 0, sentAt: new Date().toISOString() };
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
