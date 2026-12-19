import { Injectable } from "@nestjs/common";
import type { Speaker } from "@prisma/client";

import { ENROL_COMMANDS, ENROL_WAKE } from "../../common/generated/enrol.js";
import type { RecorderAnswerPayload } from "../../common/generated/recorder_answer.js";
import { PrismaService } from "../../database/prisma.service.js";
import { normalised } from "../commands/command-rules.js";
import { featuresOf } from "../devices/features.js";
import { RegistryService } from "../speakers/registry.service.js";

/** What opening an enrolment came to: the answer for the board, and the part it opened or gave back. */
export interface Enrolled {
  answer: RecorderAnswerPayload;
  speaker?: Speaker;
  sessionId?: string;
}

/** A person's voice enrolment on their board's page (KEHOACH 10.18): a session of purpose ENROL holding the commands the
 *  board listens to, enrol_commands of them, each said after the wake word, then the passages in use when the board
 *  records takes. */
@Injectable()
export class EnrolService {
  constructor(
    private readonly db: PrismaService,
    private readonly registry: RegistryService,
  ) {}

  /** Open the enrolment of the person code names on the board, or give back the one they have open there; opening one
   *  closes any other enrolment open on the board. */
  async open(deviceId: string, code: string | undefined, ownerId: string): Promise<Enrolled> {
    const row = code
      ? await this.db.deviceRecorder.findFirst({ where: { deviceId, removedAt: null, speaker: { code, erasedAt: null } }, include: { speaker: true } })
      : null;
    if (!row) {
      return { answer: { op: "ENROL", state: "NOT_FOUND" } };
    }
    const purposes = (await this.registry.purposesOf([row.speakerId])).get(row.speakerId);
    const commands = await this.commandsOf(deviceId);
    if (!purposes?.has("SPEAKER_ID") || commands.length === 0) {
      return { answer: { op: "ENROL", state: "REFUSED" } };
    }
    const answer: RecorderAnswerPayload = { op: "ENROL", state: "OPENED", code: row.speaker.code };
    const sessionId = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`board-work:${deviceId}`}))`;
      const held = await tx.recordingSession.findFirst({
        where: { deviceId, speakerId: row.speakerId, purpose: "ENROL", closedAt: null },
        orderBy: { openedAt: "desc" },
      });
      if (held && (await this.resumable(held.id, held.phraseIds))) {
        return held.id;
      }
      await tx.recordingSession.updateMany({ where: { deviceId, purpose: "ENROL", closedAt: null }, data: { closedAt: new Date() } });
      const passages = (await this.records(deviceId)) ? await this.passages() : [];
      const made = await tx.recordingSession.create({
        data: {
          speakerId: row.speakerId,
          source: "BOARD",
          purpose: "ENROL",
          deviceId,
          phraseIds: [...commands, ...passages],
          lead: ENROL_WAKE,
          styles: ["NORMAL"],
          takes: 1,
          openedById: ownerId,
        },
      });
      return made.id;
    });
    return { answer, speaker: row.speaker, sessionId };
  }

  /** The COMMAND phrases a person says to enrol on this board: enrol_commands of what the board's set listens for, its
   *  commands before what begins each kind of work, round again when the set holds fewer. */
  async commandsOf(deviceId: string): Promise<string[]> {
    const device = await this.db.device.findUnique({
      where: { deviceId },
      select: {
        commandSet: {
          select: {
            items: { orderBy: { position: "asc" }, select: { text: true } },
            activities: { orderBy: { activity: { createdAt: "asc" } }, select: { activity: { select: { phrase: true } } } },
          },
        },
      },
    });
    const set = device?.commandSet;
    const lines = set ? [...set.items.map((one) => one.text), ...set.activities.map((one) => one.activity.phrase)] : [];
    const phrases = await this.db.phrase.findMany({ where: { kind: "COMMAND" }, select: { id: true, text: true } });
    const byText = new Map(phrases.map((one) => [normalised(one.text), one.id]));
    const ids = [...new Set(lines.flatMap((line) => byText.get(normalised(line)) ?? []))];
    return ids.length === 0 ? [] : Array.from({ length: ENROL_COMMANDS }, (_, at) => ids[at % ids.length]);
  }

  // A part comes back while a slot lacks a sample, unless it was left among its commands: the chip makes its voiceprint
  // from all of them in one go, so such a part starts over (KEHOACH 10.18).
  private async resumable(sessionId: string, phraseIds: string[]): Promise<boolean> {
    const [phrases, held] = await Promise.all([
      this.db.phrase.findMany({ where: { id: { in: phraseIds }, kind: "PASSAGE" }, select: { id: true } }),
      this.db.sample.findMany({ where: { sessionId, status: { in: ["ACCEPTED", "REVIEW", "PENDING"] } }, select: { phraseId: true } }),
    ]);
    const passages = new Set(phrases.map((one) => one.id));
    const commands = phraseIds.filter((id) => !passages.has(id)).length;
    const said = held.filter((one) => one.phraseId !== null && !passages.has(one.phraseId)).length;
    return held.length < phraseIds.length && (said === 0 || said >= commands);
  }

  private async passages(): Promise<string[]> {
    const rows = await this.db.phrase.findMany({ where: { kind: "PASSAGE", active: true }, orderBy: { position: "asc" }, select: { id: true } });
    return rows.map((one) => one.id);
  }

  // Passages are read only where takes are recorded: a board with the samples feature, a card and a camera.
  private async records(deviceId: string): Promise<boolean> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { features: true, board: true } });
    return device !== null && featuresOf(device).includes("samples");
  }
}
