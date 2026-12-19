import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { Prisma, type Release, type VisionSwitch, type VisionSwitchStep } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import type { StatusPayload } from "../../common/generated/status.js";
import { PrismaService } from "../../database/prisma.service.js";
import { ActivitiesService, worded } from "../activities/activities.service.js";
import { activitiesIn, classLabels, pickedAction, visionClasses, type SwitchPick, type WholeActivity } from "../activities/activity-lines.js";
import { OBJECTS_MAX } from "../activities/dto/activity.dto.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { CommandsService } from "../commands/commands.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import type { ReleaseContents } from "./release-image.js";
import type { EmptiedPictureView, PictureView, StartVisionSwitchDto, VisionPlanView, VisionSwitchView } from "./dto/vision-switch.dto.js";
import { RolloutsService } from "./rollouts.service.js";

const RUNNING: VisionSwitchStep[] = ["SET", "OTA", "PRUNE"];
// Refusals a switch waits out: it offers the image only once the board runs the set, and only then can it be online.
const PASSING = new Set(["RELEASE_LACKS_OBJECTS", "DEVICE_OFFLINE", "OTA_IN_PROGRESS", "BROKER_DOWN"]);

type Picture = Pick<SwitchPick, "activityId" | "position" | "objects">;
type Running = VisionSwitch & { release: Release; target: { id: string; name: string } | null };
const WITH = { release: true, target: { select: { id: true, name: true } } } as const;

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
      .map(({ position, objects, sayAsk, sayMissing }) => ({ activityId: activity.id, activityName: activity.name, position, objects, sayAsk, sayMissing })),
  );
}

/** One press of Sửa việc rồi đổi carried to its end (KEHOACH 10.10). With picks: objects the new model knows added beside
 *  the old, the set sent, the image offered once the board runs that set, the old objects dropped once it runs the image.
 *  With another set: the image offered at once, and the board moved to that set once it runs the image. */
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

  /** The pictures of the board's set the release's model would leave without an object it knows, the model's classes, and
   *  the other sets the board may move to with how many of their pictures it would leave so.
   *  @throws NotFoundException DEVICE_NOT_FOUND or RELEASE_NOT_FOUND; ConflictException RELEASE_WRONG_KIND */
  async plan(deviceId: string, releaseId: string): Promise<VisionPlanView> {
    const { device, release, activities } = await this.target(deviceId, releaseId);
    const classes = classesOf(release);
    const known = new Set(classes);
    const labels = await classLabels(this.db);
    const others = await this.db.commandSet.findMany({
      where: { kind: "ACTIVITIES", activities: { some: {} }, ...(device.commandSetId ? { NOT: { id: device.commandSetId } } : {}) },
      orderBy: { name: "asc" },
      select: { id: true, name: true, activities: { select: { activity: { include: { actions: true } } } } },
    });
    return {
      releaseId: release.id,
      version: release.version,
      classes: classes.map((name) => ({ name, label: labels.get(name) ?? null })),
      pictures: emptied(activities, known),
      sets: others.map((set) => ({
        id: set.id,
        name: set.name,
        activities: set.activities.length,
        emptied: emptied(set.activities.map((one) => one.activity), known).length,
      })),
    };
  }

  /** The board's latest switch, running or ended; null when it never had one. */
  async current(deviceId: string): Promise<VisionSwitchView | null> {
    const found = await this.db.visionSwitch.findFirst({ where: { deviceId }, orderBy: { createdAt: "desc" }, include: WITH });
    return found ? this.view(found) : null;
  }

  /** Record the switch at SET and take its first step: with picks, their objects added to their pictures and the board's set
   *  sent; with another set, the image offered (KEHOACH 10.10).
   *  @throws BadRequestException VALIDATION_FAILED unless one of picks and setId is given, LINE_CHARS or LINE_LONG;
   *          ConflictException the release's refusal, VISION_PICKS_INVALID, ACTIVITY_OBJECTS_TOO_MANY, VISION_SET_INVALID,
   *          VISION_SET_LACKS_OBJECTS or VISION_SWITCH_RUNNING */
  async start(deviceId: string, body: StartVisionSwitchDto, viewer: Viewer): Promise<VisionSwitchView> {
    if ((body.picks === undefined) === (body.setId === undefined)) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["picks", "setId"] });
    }
    const { device, release, activities } = await this.target(deviceId, body.releaseId);
    const refusal = await this.rollouts.refusalOf(deviceId, release.id);
    if (refusal !== null && !PASSING.has(refusal)) {
      throw new ConflictException(refusal);
    }
    const setId = device.commandSetId;
    if (setId === null) {
      throw new ConflictException("VISION_PICKS_INVALID");
    }
    const known = new Set(classesOf(release));
    const row = { deviceId, releaseId: release.id, setId, fromVersion: device.activitiesVersion ?? 0, createdById: viewer.userId };
    const picks = body.picks && this.checked(body.picks, activities, known);
    if (picks) {
      const { created, trail } = await this.recorded(async (tx) => {
        const changed = await this.added(tx, picks);
        return { created: await tx.visionSwitch.create({ data: { ...row, picks: picks as unknown as Prisma.InputJsonValue }, include: WITH }), trail: changed };
      });
      await this.told(created, viewer, { picks: trail });
      await this.commands.send(setId, [deviceId], viewer);
      this.news(deviceId);
      return this.view(created);
    }
    const target = await this.targetSet(body.setId ?? "", setId, known);
    const created = await this.recorded((tx) => tx.visionSwitch.create({ data: { ...row, targetId: target.id, picks: [] }, include: WITH }));
    await this.told(created, viewer, { set: target });
    this.news(deviceId);
    await this.offer(created);
    return this.view(await this.db.visionSwitch.findUniqueOrThrow({ where: { id: created.id }, include: WITH }));
  }

  // One switch runs on a board at a time; the index of the running ones says so when two presses meet.
  private async recorded<T>(write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await this.db.$transaction(write);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("VISION_SWITCH_RUNNING");
      }
      throw error;
    }
  }

  private async added(tx: Prisma.TransactionClient, picks: SwitchPick[]): Promise<(SwitchPick & { from: string[]; to: string[] })[]> {
    const trail: (SwitchPick & { from: string[]; to: string[] })[] = [];
    for (const pick of picks) {
      const where = { activityId_position: { activityId: pick.activityId, position: pick.position } };
      const action = await tx.activityAction.findUniqueOrThrow({ where });
      const objects = [...new Set([...action.objects, ...pick.objects])];
      await tx.activityAction.update({ where, data: { objects } });
      trail.push({ ...pick, from: action.objects, to: objects });
    }
    const touched = await tx.commandSetActivity.findMany({
      where: { activityId: { in: picks.map((one) => one.activityId) } },
      select: { setId: true },
      distinct: ["setId"],
    });
    for (const set of touched) {
      this.activities.fits(await activitiesIn(tx, set.setId));
    }
    return trail;
  }

  private async told(created: Running, viewer: Viewer, what: Record<string, unknown>): Promise<void> {
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.VISION_SWITCH,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: created.deviceId,
      meta: { releaseId: created.releaseId, version: created.release.version, ...what } as unknown as Prisma.InputJsonValue,
    });
  }

  // Another set of work than the board's, every picture of which the new model sees an object of.
  private async targetSet(id: string, current: string, known: ReadonlySet<string>): Promise<{ id: string; name: string }> {
    const set = await this.db.commandSet.findUnique({ where: { id }, select: { id: true, name: true, kind: true } });
    const activities = set?.kind === "ACTIVITIES" ? await activitiesIn(this.db, id) : [];
    if (!set || id === current || activities.length === 0) {
      throw new ConflictException("VISION_SET_INVALID");
    }
    if (emptied(activities, known).length > 0) {
      throw new ConflictException("VISION_SET_LACKS_OBJECTS");
    }
    return { id: set.id, name: set.name };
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
    const result = await this.rollouts.offer(running.releaseId, [deviceId], viewer, running.targetId !== null);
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
    const running = await this.db.visionSwitch.findFirst({ where: { deviceId, step: { in: RUNNING } }, include: WITH });
    if (!running) {
      return;
    }
    const passed = taken !== undefined && taken > running.fromVersion;
    if (running.step === "SET" && (passed || running.targetId !== null)) {
      await this.offer(running);
    } else if (running.step === "OTA" && vision === running.release.version) {
      await this.prune(running);
    } else if (running.step === "PRUNE" && passed) {
      await this.move(running, "PRUNE", { step: "DONE" });
    }
  }

  // A board already on the image goes straight on; one offline or busy is offered at its next heartbeat.
  private async offer(running: Running): Promise<void> {
    const result = await this.rollouts.offer(running.releaseId, [running.deviceId], { userId: running.createdById }, running.targetId !== null);
    const refused = result.refused.find((one) => one.deviceId === running.deviceId);
    if (!refused) {
      await this.move(running, "SET", { step: "OTA" });
    } else if (refused.code === "RELEASE_ALREADY_RUNNING") {
      await this.prune(running);
    } else {
      this.log.log(`${running.deviceId}: the image of its vision switch waits: ${refused.code}`);
    }
  }

  /** The last step, taken first so that a second message at once finds it taken: the board moved to the switch's target set,
   *  or each picked action left with the objects the new model knows and the lines the pick gives, unless another board on a
   *  set holding that kind of work runs a model knowing none of the picks. The set is sent when anything changed, else the
   *  switch ends. */
  private async prune(running: Running): Promise<void> {
    const device = await this.db.device.findUniqueOrThrow({ where: { deviceId: running.deviceId }, select: { activitiesVersion: true } });
    if (!(await this.move(running, running.step, { step: "PRUNE", fromVersion: device.activitiesVersion ?? 0 }))) {
      return;
    }
    const [by, models] = [{ userId: running.createdById }, new Map([[running.deviceId, running.release.version]])];
    if (running.targetId !== null) {
      await this.commands.send(running.targetId, [running.deviceId], by, models);
      return;
    }
    const { dropped, changed } = await this.pruned(running);
    const json = dropped as unknown as Prisma.InputJsonValue;
    if (!changed) {
      await this.move({ ...running, step: "PRUNE" }, "PRUNE", { step: "DONE", dropped: json });
      return;
    }
    await this.db.visionSwitch.update({ where: { id: running.id }, data: { dropped: json } });
    await this.commands.send(running.setId, [running.deviceId], by, models);
  }

  private async pruned(running: Running): Promise<{ dropped: Picture[]; changed: boolean }> {
    const [known, classes] = [new Set(classesOf(running.release)), await visionClasses(this.db)];
    const dropped: Picture[] = [];
    let changed = false;
    for (const pick of running.picks as unknown as SwitchPick[]) {
      const { activityId, position } = pick;
      const where = { activityId_position: { activityId, position } };
      const action = await this.db.activityAction.findUnique({ where });
      if (!action || (await this.neededElsewhere(running.deviceId, pick, classes))) {
        continue;
      }
      const left = pickedAction(action, pick, known);
      const old = action.objects.filter((name) => !known.has(name));
      if (old.length === 0 && left.sayAsk === action.sayAsk && left.sayMissing === action.sayMissing) {
        continue;
      }
      changed = true;
      await this.db.activityAction.update({ where, data: { objects: left.objects, sayAsk: left.sayAsk, sayMissing: left.sayMissing } });
      await this.audit.record({
        actorId: running.createdById ?? undefined,
        action: AUDIT_ACTIONS.ACTIVITY_UPDATE,
        subject: AUDIT_SUBJECTS.ACTIVITY,
        subjectId: activityId,
        meta: { position, from: action.objects, to: left.objects, sayAsk: left.sayAsk, sayMissing: left.sayMissing, switchId: running.id },
      });
      if (old.length > 0) {
        dropped.push({ activityId, position, objects: old });
      }
    }
    return { dropped, changed };
  }

  // Another active board whose set holds the work and whose model, one a release shipped, knows none of the picks.
  private async neededElsewhere(deviceId: string, pick: Picture, classes: Map<string, Set<string>>): Promise<boolean> {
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
    const running = await this.db.visionSwitch.findFirst({ where: { deviceId, step: { in: RUNNING } }, include: WITH });
    if (!running) {
      throw new ConflictException("VISION_SWITCH_NOT_RUNNING");
    }
    return running;
  }

  private async target(
    deviceId: string,
    releaseId: string,
  ): Promise<{ device: { commandSetId: string | null; activitiesVersion: number | null }; release: Release; activities: WholeActivity[] }> {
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
  // and no picture past OBJECTS_MAX once its objects and the picks are counted; its lines in the form they are kept.
  private checked(picks: SwitchPick[], activities: WholeActivity[], known: ReadonlySet<string>): SwitchPick[] {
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
    return picks.map((pick, at) => ({
      activityId: pick.activityId,
      position: pick.position,
      objects: [...new Set(pick.objects)],
      ...worded(pick, ["sayAsk", "sayMissing"], `picks.${at}.`),
    }));
  }

  private async view(found: Running): Promise<VisionSwitchView> {
    const names = new Map((await this.db.activity.findMany({ select: { id: true, name: true } })).map((one) => [one.id, one.name]));
    const named = (list: Picture[] | null): PictureView[] =>
      (list ?? []).map(({ activityId, position, objects }) => ({ activityId, activityName: names.get(activityId) ?? "", position, objects }));
    return {
      id: found.id,
      deviceId: found.deviceId,
      releaseId: found.releaseId,
      version: found.release.version,
      step: found.step,
      picks: named(found.picks as unknown as Picture[]),
      dropped: named(found.dropped as unknown as Picture[] | null),
      target: found.target,
      createdAt: found.createdAt.toISOString(),
      updatedAt: found.updatedAt.toISOString(),
    };
  }

  private news(deviceId: string): void {
    this.bus.emit(BOARD_FEED, { feed: "rollout", deviceId, ownerId: null, active: true, body: {} } satisfies BoardFeed);
  }
}
