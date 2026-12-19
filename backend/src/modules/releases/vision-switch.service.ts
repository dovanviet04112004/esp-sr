import { ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { Prisma, type Release, type VisionSwitch, type VisionSwitchStep } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import type { StatusPayload } from "../../common/generated/status.js";
import { PrismaService } from "../../database/prisma.service.js";
import { ActivitiesService } from "../activities/activities.service.js";
import { activitiesIn, classLabels, visionClasses, type WholeActivity } from "../activities/activity-lines.js";
import { OBJECTS_MAX } from "../activities/dto/activity.dto.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { CommandsService } from "../commands/commands.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import type { ReleaseContents } from "./release-image.js";
import type { EmptiedPictureView, StartVisionSwitchDto, VisionPickView, VisionPlanView, VisionSwitchView } from "./dto/vision-switch.dto.js";
import { RolloutsService } from "./rollouts.service.js";

const RUNNING: VisionSwitchStep[] = ["SET", "OTA", "PRUNE"];
// Refusals a switch waits out: it offers the image only once the board runs the set, and only then can it be online.
const PASSING = new Set(["RELEASE_LACKS_OBJECTS", "DEVICE_OFFLINE", "OTA_IN_PROGRESS", "BROKER_DOWN"]);

interface Pick {
  activityId: string;
  position: number;
  objects: string[];
}

type Running = VisionSwitch & { release: Release };

function keyOf(one: { activityId: string; position: number }): string {
  return `${one.activityId}:${one.position}`;
}

function classesOf(release: Release): string[] {
  return (release.contents as unknown as ReleaseContents | null)?.vision?.classes ?? [];
}

/** The photo actions of activities that ask for objects of which known holds none: what the model would leave empty. */
function emptied(activities: WholeActivity[], known: ReadonlySet<string>): EmptiedPictureView[] {
  return activities.flatMap((activity) =>
    activity.actions
      .filter((action) => action.kind === "PHOTO" && action.objects.length > 0 && action.objects.every((name) => !known.has(name)))
      .map((action) => ({ activityId: activity.id, activityName: activity.name, position: action.position, objects: action.objects })),
  );
}

/** One press of Sửa việc rồi đổi carried to its end: objects the new model knows added beside the old, the set sent, the
 *  image offered once the board runs that set, the old objects dropped once it runs the image (KEHOACH 10.10). */
@Injectable()
export class VisionSwitchService {
  private readonly log = new Logger(VisionSwitchService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly rollouts: RolloutsService,
    private readonly commands: CommandsService,
    private readonly activities: ActivitiesService,
    private readonly audit: AuditService,
    private readonly bus: EventEmitter2,
  ) {}

  /** The pictures of the board's set the release's model would leave without an object it knows, and the model's classes.
   *  @throws NotFoundException DEVICE_NOT_FOUND or RELEASE_NOT_FOUND; ConflictException RELEASE_WRONG_KIND */
  async plan(deviceId: string, releaseId: string): Promise<VisionPlanView> {
    const { release, activities } = await this.target(deviceId, releaseId);
    const classes = classesOf(release);
    const labels = await classLabels(this.db);
    return {
      releaseId: release.id,
      version: release.version,
      classes: classes.map((name) => ({ name, label: labels.get(name) ?? null })),
      pictures: emptied(activities, new Set(classes)),
    };
  }

  /** The board's latest switch, running or ended; null when it never had one. */
  async current(deviceId: string): Promise<VisionSwitchView | null> {
    const found = await this.db.visionSwitch.findFirst({ where: { deviceId }, orderBy: { createdAt: "desc" }, include: { release: true } });
    return found ? this.view(found) : null;
  }

  /** Add each pick's objects to its action, record the switch at SET and send the board's set (KEHOACH 10.10).
   *  @throws ConflictException the release's refusal, VISION_PICKS_INVALID, ACTIVITY_OBJECTS_TOO_MANY or VISION_SWITCH_RUNNING */
  async start(deviceId: string, body: StartVisionSwitchDto, viewer: Viewer): Promise<VisionSwitchView> {
    const { device, release, activities } = await this.target(deviceId, body.releaseId);
    const refusal = await this.rollouts.refusalOf(deviceId, release.id);
    if (refusal !== null && !PASSING.has(refusal)) {
      throw new ConflictException(refusal);
    }
    const setId = device.commandSetId;
    if (setId === null) {
      throw new ConflictException("VISION_PICKS_INVALID");
    }
    const picks = this.checked(body.picks, activities, new Set(classesOf(release)));
    const switched = await this.db.$transaction(async (tx) => {
      const trail: (Pick & { from: string[]; to: string[] })[] = [];
      for (const pick of picks) {
        const action = await tx.activityAction.findUniqueOrThrow({ where: { activityId_position: { activityId: pick.activityId, position: pick.position } } });
        const objects = [...new Set([...action.objects, ...pick.objects])];
        await tx.activityAction.update({ where: { activityId_position: { activityId: pick.activityId, position: pick.position } }, data: { objects } });
        trail.push({ ...pick, from: action.objects, to: objects });
      }
      for (const set of await tx.commandSetActivity.findMany({ where: { activityId: { in: picks.map((one) => one.activityId) } }, select: { setId: true }, distinct: ["setId"] })) {
        this.activities.fits(await activitiesIn(tx, set.setId));
      }
      const created = await tx.visionSwitch.create({
        data: { deviceId, releaseId: release.id, setId, picks: picks as unknown as Prisma.InputJsonValue, fromVersion: device.activitiesVersion ?? 0, createdById: viewer.userId },
        include: { release: true },
      });
      return { created, trail };
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("VISION_SWITCH_RUNNING");
      }
      throw error;
    });
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.VISION_SWITCH, subject: AUDIT_SUBJECTS.DEVICE, subjectId: deviceId, meta: { releaseId: release.id, version: release.version, picks: switched.trail } as unknown as Prisma.InputJsonValue });
    await this.commands.send(setId, [deviceId], viewer);
    this.news(deviceId);
    return this.view(switched.created);
  }

  /** Stop the board's running switch where it stands: the objects added stay, right for both models.
   *  @throws ConflictException VISION_SWITCH_NOT_RUNNING */
  async cancel(deviceId: string, viewer: Viewer): Promise<VisionSwitchView> {
    const running = await this.running(deviceId);
    await this.db.visionSwitch.updateMany({ where: { id: running.id, step: { in: RUNNING } }, data: { step: "CANCELLED" } });
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.VISION_CANCEL, subject: AUDIT_SUBJECTS.DEVICE, subjectId: deviceId, meta: { switchId: running.id, step: running.step } });
    this.news(deviceId);
    return this.view({ ...running, step: "CANCELLED" });
  }

  /** Offer the image again to a board whose switch waits at OTA, as after an update that failed.
   *  @throws ConflictException VISION_SWITCH_NOT_RUNNING, VISION_SWITCH_NOT_AT_OTA, or the release's refusal */
  async retry(deviceId: string, viewer: Viewer): Promise<VisionSwitchView> {
    const running = await this.running(deviceId);
    if (running.step !== "OTA") {
      throw new ConflictException("VISION_SWITCH_NOT_AT_OTA");
    }
    const result = await this.rollouts.offer(running.releaseId, [deviceId], viewer);
    const refused = result.refused.find((one) => one.deviceId === deviceId);
    if (refused) {
      throw new ConflictException(refused.code);
    }
    await this.audit.record({ actorId: viewer.userId, action: AUDIT_ACTIONS.VISION_RETRY, subject: AUDIT_SUBJECTS.DEVICE, subjectId: deviceId, meta: { switchId: running.id } });
    this.news(deviceId);
    return this.view(running);
  }

  // Read off the board's own message, not the Device row another listener may not have written yet.
  @OnEvent(BOARD_EVENT.heartbeat)
  async onHeartbeat(message: BoardMessage<HeartbeatPayload>): Promise<void> {
    await this.advance(message.deviceId, message.payload.activitiesVersion, message.payload.vision);
  }

  @OnEvent(BOARD_EVENT.status)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    if (!message.retained) {
      await this.advance(message.deviceId, undefined, message.payload.vision);
    }
  }

  // A step that fails waits for the board's next message, which tries it again.
  private async advance(deviceId: string, taken: number | undefined, vision: string | undefined): Promise<void> {
    try {
      await this.step(deviceId, taken, vision);
    } catch (error) {
      this.log.warn(`${deviceId}: vision switch step failed, tried again at its next message: ${(error as Error).message}`);
    }
  }

  private async step(deviceId: string, taken: number | undefined, vision: string | undefined): Promise<void> {
    const running = await this.db.visionSwitch.findFirst({ where: { deviceId, step: { in: RUNNING } }, include: { release: true } });
    if (!running) {
      return;
    }
    const passed = taken !== undefined && taken > running.fromVersion;
    if (running.step === "SET" && passed) {
      await this.offer(running);
    } else if (running.step === "OTA" && vision === running.release.version) {
      await this.prune(running);
    } else if (running.step === "PRUNE" && passed) {
      await this.move(running, "PRUNE", { step: "DONE" });
    }
  }

  // A board already on the image goes straight on; one offline or busy is offered at its next heartbeat.
  private async offer(running: Running): Promise<void> {
    const result = await this.rollouts.offer(running.releaseId, [running.deviceId], { userId: running.createdById });
    const refused = result.refused.find((one) => one.deviceId === running.deviceId);
    if (!refused) {
      await this.move(running, "SET", { step: "OTA" });
    } else if (refused.code === "RELEASE_ALREADY_RUNNING") {
      await this.prune(running);
    } else {
      this.log.log(`${running.deviceId} runs the set; the image waits: ${refused.code}`);
    }
  }

  /** Drop from each picked action the objects the new model does not know, unless another board on a set holding that
   *  kind of work runs a model knowing none of the picks; send the set when anything left, else end. The step is taken
   *  first, so a second message at once finds it taken and does nothing. */
  private async prune(running: Running): Promise<void> {
    const device = await this.db.device.findUniqueOrThrow({ where: { deviceId: running.deviceId }, select: { activitiesVersion: true } });
    if (!(await this.move(running, running.step, { step: "PRUNE", fromVersion: device.activitiesVersion ?? 0 }))) {
      return;
    }
    const known = new Set(classesOf(running.release));
    const classes = await visionClasses(this.db);
    const dropped: Pick[] = [];
    for (const pick of running.picks as unknown as Pick[]) {
      const where = { activityId_position: { activityId: pick.activityId, position: pick.position } };
      const action = await this.db.activityAction.findUnique({ where });
      const old = action?.objects.filter((name) => !known.has(name)) ?? [];
      if (!action || old.length === 0 || (await this.neededElsewhere(running.deviceId, pick, classes))) {
        continue;
      }
      const objects = action.objects.filter((name) => known.has(name));
      await this.db.activityAction.update({ where, data: { objects } });
      await this.audit.record({
        actorId: running.createdById ?? undefined,
        action: AUDIT_ACTIONS.ACTIVITY_UPDATE,
        subject: AUDIT_SUBJECTS.ACTIVITY,
        subjectId: pick.activityId,
        meta: { position: pick.position, from: action.objects, to: objects, switchId: running.id },
      });
      dropped.push({ ...pick, objects: old });
    }
    const taken = { ...running, step: "PRUNE" as const };
    const json = dropped as unknown as Prisma.InputJsonValue;
    if (dropped.length === 0) {
      await this.move(taken, "PRUNE", { step: "DONE", dropped: json });
      return;
    }
    await this.db.visionSwitch.update({ where: { id: running.id }, data: { dropped: json } });
    await this.commands.send(running.setId, [running.deviceId], { userId: running.createdById });
  }

  // Another active board whose set holds the work and whose model, one a release shipped, knows none of the picks.
  private async neededElsewhere(deviceId: string, pick: Pick, classes: Map<string, Set<string>>): Promise<boolean> {
    const others = await this.db.device.findMany({
      where: { deviceId: { not: deviceId }, status: "ACTIVE", commandSet: { activities: { some: { activityId: pick.activityId } } } },
      select: { visionVersion: true },
    });
    return others.some((one) => {
      const known = classes.get(one.visionVersion ?? "");
      return known !== undefined && pick.objects.every((name) => !known.has(name));
    });
  }

  // Conditioned on the step read, so two messages at once move a switch once.
  private async move(running: Running, from: VisionSwitchStep, data: Prisma.VisionSwitchUpdateManyMutationInput): Promise<boolean> {
    const moved = await this.db.visionSwitch.updateMany({ where: { id: running.id, step: from }, data });
    if (moved.count > 0) {
      this.log.log(`${running.deviceId}: vision switch ${from} → ${String(data.step)}`);
      this.news(running.deviceId);
    }
    return moved.count > 0;
  }

  private async running(deviceId: string): Promise<Running> {
    const running = await this.db.visionSwitch.findFirst({ where: { deviceId, step: { in: RUNNING } }, include: { release: true } });
    if (!running) {
      throw new ConflictException("VISION_SWITCH_NOT_RUNNING");
    }
    return running;
  }

  private async target(deviceId: string, releaseId: string): Promise<{ device: { commandSetId: string | null; activitiesVersion: number | null }; release: Release; activities: WholeActivity[] }> {
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { commandSetId: true, activitiesVersion: true } });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const release = await this.db.release.findUnique({ where: { id: releaseId } });
    if (!release) {
      throw new NotFoundException("RELEASE_NOT_FOUND");
    }
    if (release.kind !== "VISION") {
      throw new ConflictException("RELEASE_WRONG_KIND");
    }
    return { device, release, activities: device.commandSetId ? await activitiesIn(this.db, device.commandSetId) : [] };
  }

  // Every picture the model would empty picked, every pick a photo action of the set naming only classes of the model,
  // and no picture past OBJECTS_MAX once its objects and the picks are counted.
  private checked(picks: Pick[], activities: WholeActivity[], known: ReadonlySet<string>): Pick[] {
    const actions = new Map(activities.flatMap((activity) => activity.actions.map((action) => [keyOf({ activityId: activity.id, position: action.position }), action])));
    const asked = new Map(picks.map((pick) => [keyOf(pick), pick]));
    const missing = emptied(activities, known).some((picture) => !asked.has(keyOf(picture)));
    const wrong = picks.some((pick) => {
      const action = actions.get(keyOf(pick));
      return (
        !action ||
        action.kind !== "PHOTO" ||
        pick.objects.some((name) => !known.has(name)) ||
        new Set([...action.objects, ...pick.objects]).size > OBJECTS_MAX
      );
    });
    if (missing || wrong || asked.size !== picks.length || activities.length === 0) {
      throw new ConflictException("VISION_PICKS_INVALID");
    }
    return picks.map(({ activityId, position, objects }) => ({ activityId, position, objects: [...new Set(objects)] }));
  }

  private async view(found: Running): Promise<VisionSwitchView> {
    const names = new Map((await this.db.activity.findMany({ select: { id: true, name: true } })).map((one) => [one.id, one.name]));
    const named = (list: Pick[] | null): VisionPickView[] => (list ?? []).map((one) => ({ ...one, activityName: names.get(one.activityId) ?? "" }));
    return {
      id: found.id,
      deviceId: found.deviceId,
      releaseId: found.releaseId,
      version: found.release.version,
      step: found.step,
      picks: named(found.picks as unknown as Pick[]),
      dropped: named(found.dropped as unknown as Pick[] | null),
      createdAt: found.createdAt.toISOString(),
      updatedAt: found.updatedAt.toISOString(),
    };
  }

  private news(deviceId: string): void {
    this.bus.emit(BOARD_FEED, { feed: "rollout", deviceId, ownerId: null, active: true, body: {} } satisfies BoardFeed);
  }
}
