import type { Readable } from "node:stream";

import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { Prisma, type Device, type Release } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import type { ActivitySetPayload } from "../../common/generated/activity_set.js";
import type { StatusPayload } from "../../common/generated/status.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS, type AuditAction } from "../audit/audit-actions.js";
import { emptiedWorks, picturesOfSet } from "../activities/activity-set.js";
import { AuditService } from "../audit/audit.service.js";
import type { BoardUpdate } from "../devices/dto/device.dto.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import { itemKey, NoticeItemsService } from "../notifications/notice-items.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import {
  RELEASE_BOARD_SHOWS,
  type BoardReleaseRowView,
  type BoardUpdateView,
  type FleetReleaseView,
  type FleetTargetView,
  type ListBoardReleasesDto,
  type ListReleaseBoardsDto,
  type NewestReleaseView,
  type OfferResultView,
  type OfferView,
  type ReleaseBoardCountsView,
  type ReleaseBoardRowView,
  type ReleaseBoardShow,
  type RolloutShow,
  type RolloutState,
} from "./dto/rollout.dto.js";
import type { ReleaseContents } from "./release-image.js";
import { RELEASE_BUCKETS } from "./releases.service.js";

const MS_PER_S = 1000;
const MS_PER_MINUTE = 60_000;
const REOFFER_KEY = "rollout:reoffer";
const REOFFER_EVERY_S = 60;
// The recovery app reports fw as recovery-<version> (KEHOACH 7.6).
const RECOVERY_FW = "recovery-";
// lastOtaResult values of contracts/schema/status.schema.json that end an attempt without the image (KEHOACH 7.6).
const FAILURES: ReadonlySet<string> = new Set(["NO_LINK", "FETCH_FAILED", "SIZE_MISMATCH", "SHA256_MISMATCH", "IMAGE_INVALID", "WRITE_FAILED", "REFUSED"]);
const GROUP: Record<RolloutState, RolloutShow> = {
  DONE: "done",
  WAITING: "active",
  UPDATING: "active",
  STUCK: "failed",
  EXPIRED: "failed",
  ROLLED_BACK: "failed",
  FAILED: "failed",
  INTERRUPTED: "failed",
};
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const OFFERED_BY = { select: { id: true, name: true } } as const;
const HELD_WITH = { otaRelease: true, otaOfferedBy: OFFERED_BY } as const;
// The boards behind that a fleet entry names, for its confirmation; the rest are counted.
const FLEET_NAMES = 20;

type Offered = Pick<
  Device,
  | "fwVersion"
  | "modelsVersion"
  | "visionVersion"
  | "otaOfferedAt"
  | "otaLinkExpiresAt"
  | "otaReportFw"
  | "otaReportResult"
  | "otaReportAt"
  | "otaRecoverySince"
>;
type Target = Pick<Release, "id" | "kind" | "version">;
type Held = Device & { otaRelease: Release | null; otaOfferedBy: { id: string; name: string } | null };
type Newest = Partial<Record<Release["kind"], Release>>;
type Running = Pick<Device, "fwVersion" | "modelsVersion" | "visionVersion">;
type Imaged = Pick<Device, "deviceId" | "chip" | "board" | "modelsVersion" | "visionVersion">;
// What some refusals weigh beyond the board's row: the floor its images set, the kinds of work it runs or waits for.
interface Guard {
  imagesFloor?: string;
  sets?: ActivitySetPayload[];
}
// Firmware first: a models or vision image may need the firmware that comes with it (KEHOACH 10.10).
const STEP_ORDER = ["FIRMWARE", "MODELS", "VISION"] as const;

/** An Update press being carried out: when, by whom, and the step after the one offered (KEHOACH 10.10). */
interface Press {
  pressedAt: Date | null;
  pressedById: string | null;
  nextReleaseId: string | null;
}
const NO_PRESS: Press = { pressedAt: null, pressedById: null, nextReleaseId: null };
const NO_PRESS_FIELDS = { otaPressedAt: null, otaPressedById: null, otaNextReleaseId: null } as const;

function pressOf(device: Device): Press {
  return { pressedAt: device.otaPressedAt, pressedById: device.otaPressedById, nextReleaseId: device.otaNextReleaseId };
}

/** The releases that bring a board to the newest of its chip and board, in the order they go. */
function stepsOf<R extends Pick<Release, "kind" | "version">>(device: Running, newest: Partial<Record<Release["kind"], R>>): R[] {
  return STEP_ORDER.flatMap((kind) => {
    const release = newest[kind];
    return release && behind(device, release) ? [release] : [];
  });
}

/** The key of a chip and board in newestByTarget's map. */
export function targetKey(one: { chip: string | null; board: string | null }): string {
  return `${one.chip ?? ""}/${one.board ?? ""}`;
}

/** The newest release of each kind for every chip and board, keyed by targetKey. */
export async function newestByTarget(db: PrismaService): Promise<Map<string, Newest>> {
  const rows = await db.$queryRaw<Release[]>`
    SELECT DISTINCT ON ("kind", "chip", "board") * FROM "Release" ORDER BY "kind", "chip", "board", "createdAt" DESC, "id" DESC`;
  const out = new Map<string, Newest>();
  for (const release of rows) {
    out.set(targetKey(release), { ...out.get(targetKey(release)), [release.kind]: release });
  }
  return out;
}

/** A board row's update label: moving now, stopped by a failed attempt, behind, or null when it runs the newest of each kind. */
export function updateOf(
  device: Offered & Pick<Device, "status">,
  offered: Pick<Release, "kind" | "version"> | null,
  newest: Partial<Record<Release["kind"], Pick<Release, "kind" | "version">>>,
  nowMs: number,
  waitMs: number,
  stuckMs: number,
): BoardUpdate | null {
  if (device.status !== "ACTIVE") {
    return null;
  }
  const offer = offered && device.otaOfferedAt && device.otaLinkExpiresAt ? offerState(device, offered, nowMs, waitMs, stuckMs) : null;
  if (offer?.state === "UPDATING" || (offer?.state === "WAITING" && offer.busy)) {
    return "UPDATING";
  }
  if (stepsOf(device, newest).length === 0) {
    return null;
  }
  return offer?.state === "FAILED" || offer?.state === "ROLLED_BACK" || offer?.state === "STUCK" ? "FAILED" : "BEHIND";
}

/** Whether the board is older than the release (KEHOACH 10.10): firmware by its X.Y.Z, so a board ahead of every release
 *  is never sent back; model and vision images by their content code, which has no order. */
function behind(device: Running, release: Pick<Release, "kind" | "version">): boolean {
  return release.kind === "FIRMWARE" ? !atLeast(device.fwVersion, release.version) : !runs(device, release);
}

/** Whether the board runs the release: fw for firmware, the models image for models, the vision image for vision. */
function runs(device: Running, release: Pick<Release, "kind" | "version">): boolean {
  const held: Record<Release["kind"], string | null> = { FIRMWARE: device.fwVersion, MODELS: device.modelsVersion, VISION: device.visionVersion };
  return held[release.kind] === release.version;
}

// MAJOR.MINOR.PATCH order; a version that cannot be read, such as recovery-0.1.0, meets no floor.
function atLeast(version: string | null, floor: string): boolean {
  const mine = VERSION.exec(version ?? "");
  const wanted = VERSION.exec(floor);
  if (!mine || !wanted) {
    return false;
  }
  for (let part = 1; part <= 3; part += 1) {
    if (Number(mine[part]) !== Number(wanted[part])) {
      return Number(mine[part]) > Number(wanted[part]);
    }
  }
  return true;
}

/** The KEHOACH 10.10 state of a board's offer of release: the first row of its table that holds. */
export function offerState(
  device: Offered,
  release: Pick<Release, "kind" | "version">,
  nowMs: number,
  waitMs: number,
  stuckMs: number,
): { state: RolloutState; reason: string | null; busy: boolean } {
  if (runs(device, release)) {
    return { state: "DONE", reason: null, busy: false };
  }
  const linkLive = (device.otaLinkExpiresAt?.getTime() ?? 0) > nowMs;
  if (!device.otaReportAt) {
    const fresh = nowMs - (device.otaOfferedAt?.getTime() ?? 0) < waitMs;
    return linkLive ? { state: "WAITING", reason: null, busy: fresh } : { state: "EXPIRED", reason: null, busy: false };
  }
  const result = device.otaReportResult;
  const failure = result !== null && FAILURES.has(result) ? result : null;
  if (result === "ROLLED_BACK") {
    return { state: "ROLLED_BACK", reason: null, busy: false };
  }
  if (device.otaReportFw?.startsWith(RECOVERY_FW)) {
    const stuck = device.otaRecoverySince !== null && nowMs - device.otaRecoverySince.getTime() > stuckMs;
    return { state: stuck ? "STUCK" : "UPDATING", reason: failure, busy: linkLive };
  }
  return failure ? { state: "FAILED", reason: failure, busy: false } : { state: "INTERRUPTED", reason: null, busy: false };
}

// What a status from the board's firmware says it runs, as the devices module stores it.
function running(status: StatusPayload): Partial<Running> {
  return {
    ...(status.fw ? { fwVersion: status.fw } : {}),
    ...(status.models ? { modelsVersion: status.models } : {}),
    ...(status.vision ? { visionVersion: status.vision } : {}),
  };
}

/** Offers of releases to boards, their states, and the files the offers link to (KEHOACH 10.10). */
function inProject(projectId: string | undefined): Prisma.DeviceWhereInput {
  return projectId ? { projectId } : {};
}

@Injectable()
export class RolloutsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(RolloutsService.name);
  private readonly waitMs: number;
  private readonly stuckMs: number;
  private readonly baseUrl: string | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: PrismaService,
    private readonly mqtt: MqttService,
    private readonly audit: AuditService,
    private readonly minio: MinioService,
    private readonly redis: RedisService,
    private readonly links: SignedLinks,
    private readonly bus: EventEmitter2,
    private readonly notices: NotificationsService,
    private readonly items: NoticeItemsService,
    config: ConfigService<Env, true>,
  ) {
    this.waitMs = config.get("OTA_WAIT_SECONDS", { infer: true }) * MS_PER_S;
    this.stuckMs = config.get("OTA_STUCK_MINUTES", { infer: true }) * MS_PER_MINUTE;
    this.baseUrl = config.get("BOARD_API_URL", { infer: true });
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), REOFFER_EVERY_S * MS_PER_S);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Offer release to each named board that may take it now; the rest come back with the reason (KEHOACH 10.10). setFollows:
   *  a set the new model sees is sent as soon as it runs, so the one held now is no reason to refuse. */
  async offer(releaseId: string, deviceIds: string[], viewer: { userId: string | null }, setFollows = false): Promise<OfferResultView> {
    const release = await this.releaseOf(releaseId);
    const wanted = [...new Set(deviceIds)];
    const devices = await this.db.device.findMany({ where: { deviceId: { in: wanted } }, include: HELD_WITH });
    const byId = new Map(devices.map((one) => [one.deviceId, one]));
    const missing = wanted.filter((one) => !byId.has(one)).map((deviceId) => ({ deviceId, code: "DEVICE_NOT_FOUND" }));
    const done = await this.offerEach(devices.map((device) => ({ device, release })), viewer.userId ?? undefined, setFollows);
    return { offered: done.offered, refused: [...missing, ...done.refused] };
  }

  /** Why release may not go to one board now, judged as its Đổi dialog judges it; null when it may (KEHOACH 10.10).
   *  @throws NotFoundException DEVICE_NOT_FOUND, or RELEASE_NOT_FOUND from releaseOf */
  async refusalOf(deviceId: string, releaseId: string): Promise<string | null> {
    const release = await this.releaseOf(releaseId);
    const device = await this.db.device.findUnique({ where: { deviceId }, include: HELD_WITH });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const [floors, sets] = await Promise.all([this.floorsOf(release.kind === "FIRMWARE" ? [device] : []), this.setsOf(release.kind === "VISION" ? [device] : [])]);
    return this.refusal(device, release, Date.now(), false, guardOf(device, floors, sets));
  }

  /** Offer release to every board of its chip and board that may take it now, as a release's page asks (KEHOACH 10.10). */
  async offerAll(releaseId: string, viewer: Viewer): Promise<OfferResultView> {
    const release = await this.releaseOf(releaseId);
    const devices = await this.targetDevices(release.chip, release.board);
    const [floors, sets] = await Promise.all([this.floorsOf(release.kind === "FIRMWARE" ? devices : []), this.setsOf(release.kind === "VISION" ? devices : [])]);
    const now = Date.now();
    const open = devices.filter((device) => this.refusal(device, release, now, false, guardOf(device, floors, sets)) === null);
    return this.offerEach(open.map((device) => ({ device, release })), viewer.userId);
  }

  /** One page of a board's chip and board's releases of one kind, newest first, older ones too, each with why it may not
   *  go to this board now: the board's Đổi dialog (KEHOACH 10.10). */
  async boardReleases(deviceId: string, query: ListBoardReleasesDto): Promise<Page<BoardReleaseRowView>> {
    const device = await this.db.device.findUnique({ where: { deviceId }, include: HELD_WITH });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    if (!device.chip || !device.board) {
      return { rows: [], total: 0, totalIsExact: true };
    }
    const term = query.search?.trim();
    const matched = term
      ? (
          await this.db.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "Release" WHERE ${codeHas(Prisma.sql`"version"`, term)} OR ${foldedHas(Prisma.sql`coalesce("note", '')`, term)}`
        ).map((one) => one.id)
      : null;
    const where: Prisma.ReleaseWhereInput = { kind: query.kind, chip: device.chip, board: device.board, ...(matched ? { id: { in: matched } } : {}) };
    const [rows, found, floors, sets] = await Promise.all([
      this.db.release.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: query.skip, take: query.take }),
      this.db.release.count({ where, take: COUNT_CEILING + 1 }),
      this.floorsOf(query.kind === "FIRMWARE" ? [device] : []),
      this.setsOf(query.kind === "VISION" ? [device] : []),
    ]);
    const now = Date.now();
    return {
      rows: rows.map((release) => ({
        ...fleetReleaseOf(release),
        minFwVersion: release.minFwVersion,
        classes: (release.contents as unknown as ReleaseContents | null)?.vision?.classes ?? null,
        refusal: this.refusal(device, release, now, false, guardOf(device, floors, sets)),
      })),
      ...countedTo(found),
    };
  }

  /** Press Update for every board taken in, or those of one chip and board, or of one group: each starts on its own path
   *  (KEHOACH 10.10). */
  async updateFleet(viewer: Viewer, { chip, board, projectId }: { chip?: string; board?: string; projectId?: string }): Promise<OfferResultView> {
    if (!this.baseUrl) {
      throw new ForbiddenException("OTA_OFF");
    }
    await this.projectExists(projectId);
    const newest = await newestByTarget(this.db);
    const devices = await this.db.device.findMany({
      where: { status: "ACTIVE", chip: chip ?? { not: null }, board: board ?? { not: null }, ...inProject(projectId) },
      orderBy: { deviceId: "asc" },
      include: HELD_WITH,
    });
    const pressedAt = new Date();
    const pairs = devices.flatMap((device) => {
      const [release, next] = stepsOf(device, newest.get(targetKey(device)) ?? {});
      return release ? [{ device, release, press: { pressedAt, pressedById: viewer.userId, nextReleaseId: next?.id ?? null } }] : [];
    });
    return this.offerEach(pairs, viewer.userId);
  }

  /** Press Update for one board: its first step now, each next one once the board reports the one ahead installed. */
  async updateBoard(deviceId: string, viewer: Viewer): Promise<OfferResultView> {
    if (!this.baseUrl) {
      throw new ForbiddenException("OTA_OFF");
    }
    const device = await this.db.device.findUnique({ where: { deviceId }, include: HELD_WITH });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const [release, next] = device.chip && device.board ? stepsOf(device, await this.newestOf(device.chip, device.board)) : [];
    if (!release) {
      return { offered: [], refused: [{ deviceId, code: "RELEASE_ALREADY_RUNNING" }] };
    }
    const press = { pressedAt: new Date(), pressedById: viewer.userId, nextReleaseId: next?.id ?? null };
    return this.offerEach([{ device, release, press }], viewer.userId);
  }

  /** Each chip and board that has releases: its newest of each kind, and how its boards stand against them; with a group,
   *  only its boards, and only the targets it has boards of. */
  async fleet(projectId?: string): Promise<FleetTargetView[]> {
    await this.projectExists(projectId);
    const targets = await this.db.release.findMany({ distinct: ["chip", "board"], select: { chip: true, board: true }, orderBy: [{ chip: "asc" }, { board: "asc" }] });
    const now = Date.now();
    const out: FleetTargetView[] = [];
    for (const { chip, board } of targets) {
      const newest = await this.newestOf(chip, board);
      const devices = await this.targetDevices(chip, board, projectId);
      if (projectId && devices.length === 0) {
        continue;
      }
      const sets = await this.setsOf(newest.VISION ? devices : []);
      const view: FleetTargetView = {
        chip,
        board,
        firmware: newest.FIRMWARE ? fleetReleaseOf(newest.FIRMWARE) : null,
        models: newest.MODELS ? fleetReleaseOf(newest.MODELS) : null,
        vision: newest.VISION ? fleetReleaseOf(newest.VISION) : null,
        boards: devices.length,
        current: 0,
        behind: 0,
        updating: 0,
        offline: 0,
        failed: 0,
        blocked: 0,
        behindBoards: [],
      };
      for (const device of devices) {
        const [step] = stepsOf(device, newest);
        if (!step) {
          view.current += 1;
          continue;
        }
        const offer = this.offerOf(device, now);
        const code = this.refusal(device, step, now, false, guardOf(device, new Map(), sets));
        if (code === null) {
          view.behind += 1;
          if (view.behindBoards.length < FLEET_NAMES) {
            view.behindBoards.push({ deviceId: device.deviceId, name: device.name, step: briefOf(step) });
          }
        } else if (code === "OTA_IN_PROGRESS") {
          view.updating += 1;
        } else if (code === "DEVICE_OFFLINE") {
          view.offline += 1;
        } else {
          view.blocked += 1;
        }
        view.failed += offer && GROUP[offer.state] === "failed" ? 1 : 0;
      }
      out.push(view);
    }
    return out;
  }

  /** A board's newest offer, the step an Update press still holds after it, and the newest release of each kind for its
   *  chip and board, with whether each may go now. */
  async board(deviceId: string): Promise<BoardUpdateView> {
    const device = await this.db.device.findUnique({ where: { deviceId }, include: HELD_WITH });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const now = Date.now();
    const newest: NewestReleaseView[] = [];
    if (device.chip && device.board) {
      const found = await this.newestOf(device.chip, device.board);
      const sets = await this.setsOf(found.VISION ? [device] : []);
      for (const release of STEP_ORDER.flatMap((kind) => found[kind] ?? [])) {
        newest.push({
          release: briefOf(release),
          createdAt: release.createdAt.toISOString(),
          note: release.note,
          refusal: this.refusal(device, release, now, true, guardOf(device, new Map(), sets)),
        });
      }
    }
    const next = device.otaNextReleaseId ? await this.db.release.findUnique({ where: { id: device.otaNextReleaseId } }) : null;
    return { enabled: this.baseUrl !== undefined, offer: this.offerOf(device, now), next: next ? briefOf(next) : null, newest };
  }

  /** The boards of a release's chip and board, each with its offer of this release and whether it may be offered now. */
  async boardsOf(releaseId: string, query: ListReleaseBoardsDto): Promise<{ rows: ReleaseBoardRowView[]; total: number }> {
    const shown = (await this.targetRows(releaseId, query.search)).filter((one) => matches(one, query.show));
    return { rows: shown.slice(query.skip, query.skip + query.take), total: shown.length };
  }

  async boardCountsOf(releaseId: string): Promise<ReleaseBoardCountsView> {
    const rows = await this.targetRows(releaseId);
    const counts: ReleaseBoardCountsView = { all: rows.length, offerable: 0, active: 0, done: 0, failed: 0 };
    for (const row of rows) {
      for (const show of RELEASE_BOARD_SHOWS) {
        counts[show] += matches(row, show) ? 1 : 0;
      }
    }
    return counts;
  }

  /** The file an update link names, while the link holds and the release is still the board's offer. */
  async image(releaseId: string, deviceId: string, exp: string, sig: string): Promise<{ stream: Readable; sizeBytes: number; sha256: string }> {
    if (this.links.secondsLeft(this.pathOf(releaseId, deviceId), Number(exp), sig) === 0) {
      throw new NotFoundException("RELEASE_NOT_FOUND");
    }
    const device = await this.db.device.findUnique({ where: { deviceId }, select: { otaReleaseId: true } });
    const release = device?.otaReleaseId === releaseId ? await this.db.release.findUnique({ where: { id: releaseId } }) : null;
    const stream = release ? await this.minio.read(RELEASE_BUCKETS[release.kind], release.objectKey) : null;
    if (!release || !stream) {
      throw new NotFoundException("RELEASE_NOT_FOUND");
    }
    return { stream, sizeBytes: release.sizeBytes, sha256: release.sha256 };
  }

  /** Keep the board's status heard after its offer: the state is read from it (KEHOACH 10.10). */
  @OnEvent(BOARD_EVENT.status)
  async onStatus(message: BoardMessage<StatusPayload>): Promise<void> {
    // The broker's kept copy and the last will say nothing about an attempt.
    if (message.retained || message.payload.state !== "ONLINE") {
      return;
    }
    const recovering = message.payload.fw?.startsWith(RECOVERY_FW) ?? false;
    const reported = { deviceId: message.deviceId, otaReleaseId: { not: null }, otaOfferedAt: { lt: message.receivedAt } };
    const heard = await this.db.device.updateMany({
      where: reported,
      data: {
        otaReportFw: message.payload.fw ?? null,
        otaReportResult: message.payload.lastOtaResult ?? null,
        otaReportAt: message.receivedAt,
        otaReportPct: message.payload.otaProgressPct ?? null,
        // The devices module writes the same versions from this status; written here too, the state read next agrees.
        ...(recovering ? {} : { otaRecoverySince: null, ...running(message.payload) }),
      },
    });
    if (heard.count === 0) {
      return;
    }
    // Kept from the first report of the recovery app on, across offers of a new link, until the board leaves it.
    if (recovering) {
      await this.db.device.updateMany({ where: { ...reported, otaRecoverySince: null }, data: { otaRecoverySince: message.receivedAt } });
    }
    this.announce(message.deviceId);
    if (message.payload.fw?.startsWith(RECOVERY_FW)) {
      await this.reofferStale({ deviceId: message.deviceId }).catch((error: Error) =>
        this.log.error(`re-offer to ${message.deviceId} failed: ${error.message}`),
      );
      return;
    }
    const before = await this.db.device.findUnique({ where: { deviceId: message.deviceId }, include: HELD_WITH });
    await this.followUp(message).catch((error: Error) => this.log.error(`the next update step of ${message.deviceId} failed: ${error.message}`));
    if (before) {
      await this.tellEnd(before, message.payload);
    }
  }

  /** Once an offer ends, the owner hears how the update went, without versions, and staff get work when it failed
   *  (KEHOACH 10.11). A next step of the same Update press is no end, so nothing is said. */
  private async tellEnd(before: Held, status: StatusPayload): Promise<void> {
    const held = await this.db.device.findUnique({ where: { deviceId: before.deviceId }, include: HELD_WITH });
    if (!held?.otaRelease || held.otaOfferedAt?.getTime() !== before.otaOfferedAt?.getTime()) {
      return;
    }
    // As in followUp, the versions come from the status, which the devices module may store after this read.
    const after = { ...held, fwVersion: status.fw ?? held.fwVersion, modelsVersion: status.models ?? held.modelsVersion, visionVersion: status.vision ?? held.visionVersion };
    const state = this.offerOf(after, Date.now())?.state;
    const since = (before.otaPressedAt ?? before.otaOfferedAt ?? new Date()).toISOString();
    const subject = { type: "DEVICE" as const, id: after.deviceId, deviceId: after.deviceId };
    if (state === "DONE") {
      await this.notices.raise("BOARD_UPDATE", subject, { stage: "DONE", since });
      await this.items.clear(itemKey("UPDATE_FAILED", after.deviceId));
    } else if (state === "FAILED" || state === "ROLLED_BACK" || state === "INTERRUPTED") {
      await this.notices.raise("BOARD_UPDATE", subject, { stage: "FAILED", since });
      await this.items.open("UPDATE_FAILED", subject, {
        facts: { release: held.otaRelease.kind, version: held.otaRelease.version, state, result: held.otaReportResult ?? "NONE" },
      });
    }
  }

  /** Carry an Update press on once the board reports the step offered installed: offer the next step of the path found
   *  again from what it runs. A step that ended short of its release ends the press (KEHOACH 10.10). */
  private async followUp(message: BoardMessage<StatusPayload>): Promise<void> {
    const held = await this.db.device.findUnique({ where: { deviceId: message.deviceId }, include: HELD_WITH });
    if (!held?.otaPressedAt || !held.otaRelease || !held.chip || !held.board) {
      return;
    }
    // The devices module stores this status on its own, maybe after this read, so the versions come from the status.
    const { fw, models, vision } = message.payload;
    const device = { ...held, online: true, fwVersion: fw ?? held.fwVersion, modelsVersion: models ?? held.modelsVersion, visionVersion: vision ?? held.visionVersion };
    const now = Date.now();
    const state = this.offerOf(device, now)?.state;
    if (state === "WAITING" || state === "UPDATING") {
      return;
    }
    // Cleared ahead of the send, and only on the offer read: the next step's offer carries the same press on.
    const cleared = await this.db.device.updateMany({
      where: { id: device.id, otaPressedAt: held.otaPressedAt, otaOfferedAt: held.otaOfferedAt },
      data: { otaPressedAt: null, otaPressedById: null, otaNextReleaseId: null },
    });
    if (cleared.count === 0 || state !== "DONE") {
      return;
    }
    const [release, next] = stepsOf(device, await this.newestOf(held.chip, held.board));
    const ended = { ...device, ...NO_PRESS_FIELDS };
    const sets = await this.setsOf(release?.kind === "VISION" ? [device] : []);
    if (!release || this.refusal(ended, release, now, false, guardOf(device, new Map(), sets)) !== null) {
      return;
    }
    const press = { pressedAt: held.otaPressedAt, pressedById: held.otaPressedById, nextReleaseId: next?.id ?? null };
    await this.send(release, ended, held.otaPressedById ?? undefined, AUDIT_ACTIONS.RELEASE_OFFER, press);
  }

  // Of several api instances one re-offers a minute's boards: the lock lives one second less than the minute.
  private async tick(): Promise<void> {
    const first = await this.redis.quick((client) => client.set(REOFFER_KEY, "1", "EX", REOFFER_EVERY_S - 1, "NX"));
    if (first !== "OK") {
      return;
    }
    await this.reofferStale({ online: true, fwVersion: { startsWith: RECOVERY_FW } }).catch((error: Error) =>
      this.log.error(`re-offer round failed: ${error.message}`),
    );
    await this.tellStuck().catch((error: Error) => this.log.error(`stuck round failed: ${error.message}`));
  }

  /** Staff get the work of every board sitting in the recovery app past OTA_STUCK_MINUTES (KEHOACH 10.10). */
  private async tellStuck(): Promise<void> {
    const stuck = await this.db.device.findMany({
      where: { status: "ACTIVE", otaRecoverySince: { lt: new Date(Date.now() - this.stuckMs) }, otaReportFw: { startsWith: RECOVERY_FW } },
      include: { otaRelease: true },
    });
    for (const device of stuck) {
      const subject = { type: "DEVICE" as const, id: device.deviceId, deviceId: device.deviceId };
      await this.items.open("UPDATE_FAILED", subject, {
        facts: {
          release: device.otaRelease?.kind ?? "FIRMWARE",
          version: device.otaRelease?.version ?? "",
          state: "STUCK",
          result: device.otaReportResult ?? "NONE",
        },
      });
    }
  }

  private async releaseOf(id: string): Promise<Release> {
    const release = await this.db.release.findUnique({ where: { id } });
    if (!release) {
      throw new NotFoundException("RELEASE_NOT_FOUND");
    }
    if (!this.baseUrl) {
      throw new ForbiddenException("OTA_OFF");
    }
    return release;
  }

  private async newestOf(chip: string, board: string): Promise<Newest> {
    const found = await Promise.all(
      STEP_ORDER.map((kind) => this.db.release.findFirst({ where: { kind, chip, board }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] })),
    );
    return Object.fromEntries(STEP_ORDER.flatMap((kind, at) => (found[at] ? [[kind, found[at]]] : []))) as Newest;
  }

  private targetDevices(chip: string, board: string, projectId?: string): Promise<Held[]> {
    return this.db.device.findMany({ where: { chip, board, status: "ACTIVE", ...inProject(projectId) }, orderBy: { deviceId: "asc" }, include: HELD_WITH });
  }

  private async projectExists(projectId: string | undefined): Promise<void> {
    if (projectId && (await this.db.project.count({ where: { id: projectId } })) === 0) {
      throw new NotFoundException("PROJECT_NOT_FOUND");
    }
  }

  // Each pair goes when its board may take it now; one that cannot comes back with the reason.
  private async offerEach(pairs: { device: Held; release: Release; press?: Press }[], actorId: string | undefined, setFollows = false): Promise<OfferResultView> {
    const [floors, sets] = await Promise.all([
      this.floorsOf(pairs.filter((one) => one.release.kind === "FIRMWARE").map((one) => one.device)),
      this.setsOf(pairs.filter((one) => one.release.kind === "VISION" && !setFollows).map((one) => one.device)),
    ]);
    const now = Date.now();
    const offered: string[] = [];
    const refused: OfferResultView["refused"] = [];
    for (const { device, release, press } of pairs) {
      const code = this.refusal(device, release, now, false, guardOf(device, floors, sets));
      if (code) {
        refused.push({ deviceId: device.deviceId, code });
        continue;
      }
      try {
        if (await this.send(release, device, actorId, AUDIT_ACTIONS.RELEASE_OFFER, press)) {
          offered.push(device.deviceId);
        } else {
          refused.push({ deviceId: device.deviceId, code: "OTA_IN_PROGRESS" });
        }
      } catch (error) {
        this.log.error(`could not offer ${release.version} to ${device.deviceId}: ${(error as Error).message}`);
        refused.push({ deviceId: device.deviceId, code: error instanceof ServiceUnavailableException ? "BROKER_DOWN" : "OFFER_FAILED" });
      }
    }
    return { offered, refused };
  }

  // A board waiting in the recovery app on an expired link gets the same release again with a fresh one. A status
  // from the recovery app says so itself, as the devices module records it in the same round.
  private async reofferStale(where: Prisma.DeviceWhereInput): Promise<void> {
    const stale = await this.db.device.findMany({
      where: { ...where, otaReleaseId: { not: null }, otaLinkExpiresAt: { lte: new Date() } },
      include: HELD_WITH,
    });
    for (const device of stale) {
      if (device.otaRelease && behind(device, device.otaRelease)) {
        await this.send(device.otaRelease, device, undefined, AUDIT_ACTIONS.RELEASE_REOFFER, pressOf(device));
      }
    }
  }

  // Why release may not go to device now, or null; the order puts the reason a person can act on first. newerOnly: the
  // board's Update card, which never shows firmware older than the board's; a release offered on its own page may go back.
  private refusal(device: Held, release: Release, nowMs: number, newerOnly = false, guard: Guard = {}): string | null {
    if (device.status !== "ACTIVE") {
      return "DEVICE_NOT_ACTIVE";
    }
    if (device.chip !== release.chip || device.board !== release.board) {
      return "RELEASE_WRONG_TARGET";
    }
    if (newerOnly ? !behind(device, release) : runs(device, release)) {
      return "RELEASE_ALREADY_RUNNING";
    }
    if (release.kind !== "FIRMWARE" && release.minFwVersion && !atLeast(device.fwVersion, release.minFwVersion)) {
      return "RELEASE_NEEDS_FIRMWARE";
    }
    if (release.kind === "VISION" && emptiesPictures(release, guard.sets)) {
      return "RELEASE_LACKS_OBJECTS";
    }
    const imagesFloor = guard.imagesFloor;
    if (release.kind === "FIRMWARE" && imagesFloor && atLeast(device.fwVersion, imagesFloor) && !atLeast(release.version, imagesFloor)) {
      return "RELEASE_BELOW_IMAGES";
    }
    if (this.offerOf(device, nowMs)?.busy) {
      return "OTA_IN_PROGRESS";
    }
    return device.online ? null : "DEVICE_OFFLINE";
  }

  /** Take the board's one offer slot, then publish down/ota; false when another offer took it first. The write is
   *  conditioned on the offer read, so two presses at once cannot both send, and a publish that fails gives the slot back. */
  private async send(release: Release, device: Device, actorId: string | undefined, action: AuditAction, press = NO_PRESS): Promise<boolean> {
    const now = Date.now();
    const offeredAt = new Date(now);
    const linkExpiresAt = new Date(this.links.expiry(now) * MS_PER_S);
    const taken = await this.db.device.updateMany({
      where: { id: device.id, otaOfferedAt: device.otaOfferedAt },
      data: {
        otaReleaseId: release.id,
        otaOfferedAt: offeredAt,
        otaOfferedById: actorId ?? null,
        otaLinkExpiresAt: linkExpiresAt,
        otaReportFw: null,
        otaReportResult: null,
        otaReportAt: null,
        otaReportPct: null,
        otaPressedAt: press.pressedAt,
        otaPressedById: press.pressedById,
        otaNextReleaseId: press.nextReleaseId,
      },
    });
    if (taken.count === 0) {
      return false;
    }
    try {
      await this.mqtt.send("ota", device.deviceId, {
        kind: release.kind,
        version: release.version,
        url: `${this.baseUrl ?? ""}${this.links.sign(this.pathOf(release.id, device.deviceId), now)}`,
        sha256: release.sha256,
        sizeBytes: release.sizeBytes,
      });
    } catch (error) {
      await this.db.device.updateMany({
        where: { id: device.id, otaOfferedAt: offeredAt },
        data: {
          otaReleaseId: device.otaReleaseId,
          otaOfferedAt: device.otaOfferedAt,
          otaOfferedById: device.otaOfferedById,
          otaLinkExpiresAt: device.otaLinkExpiresAt,
          otaReportFw: device.otaReportFw,
          otaReportResult: device.otaReportResult,
          otaReportAt: device.otaReportAt,
          otaPressedAt: device.otaPressedAt,
          otaPressedById: device.otaPressedById,
          otaNextReleaseId: device.otaNextReleaseId,
        },
      });
      throw error;
    }
    await this.audit.record({
      actorId,
      action,
      subject: AUDIT_SUBJECTS.DEVICE,
      subjectId: device.deviceId,
      meta: { releaseId: release.id, kind: release.kind, version: release.version },
    });
    this.log.log(`offered ${release.kind} ${release.version} to ${device.deviceId}`);
    this.announce(device.deviceId);
    // A new offer replaces a failed one; a re-offer of the same one is no news to the owner.
    await this.items.clear(itemKey("UPDATE_FAILED", device.deviceId));
    if (action === AUDIT_ACTIONS.RELEASE_OFFER) {
      const subject = { type: "DEVICE" as const, id: device.deviceId, deviceId: device.deviceId };
      await this.notices.raise("BOARD_UPDATE", subject, { stage: "OFFERED", since: (press.pressedAt ?? offeredAt).toISOString() });
    }
    return true;
  }

  private offerOf(device: Held, nowMs: number): OfferView | null {
    const release = device.otaRelease;
    if (!release || !device.otaOfferedAt || !device.otaLinkExpiresAt) {
      return null;
    }
    const state = offerState(device, release, nowMs, this.waitMs, this.stuckMs);
    const moving = state.state === "WAITING" || state.state === "UPDATING" || state.state === "STUCK";
    const inRecovery = state.state === "UPDATING" || state.state === "STUCK";
    return {
      release: briefOf(release),
      ...state,
      offeredAt: device.otaOfferedAt.toISOString(),
      offeredBy: device.otaOfferedBy,
      linkExpiresAt: device.otaLinkExpiresAt.toISOString(),
      progressPct: inRecovery ? device.otaReportPct : null,
      offline: moving && !device.online,
      recoverySince: inRecovery ? (device.otaRecoverySince?.toISOString() ?? null) : null,
    };
  }

  /** The kinds of work each board runs and the newest set sent to it, the sets a vision image must leave a known object in
   *  every picture of (KEHOACH 3.22). */
  private async setsOf(devices: Pick<Device, "deviceId">[]): Promise<Map<string, ActivitySetPayload[]>> {
    const sets = new Map<string, ActivitySetPayload[]>();
    if (devices.length === 0) {
      return sets;
    }
    const rows = await this.db.$queryRaw<{ deviceId: string; set: ActivitySetPayload }[]>`
      SELECT s."deviceId", s."set" FROM "ActivitySend" s JOIN "Device" d ON d."deviceId" = s."deviceId"
       WHERE s."deviceId" IN (${Prisma.join(devices.map((one) => one.deviceId))})
         AND (s."version" = d."activitiesVersion" OR s."version" = (SELECT max(x."version") FROM "ActivitySend" x WHERE x."deviceId" = s."deviceId"))`;
    for (const row of rows) {
      sets.set(row.deviceId, [...(sets.get(row.deviceId) ?? []), row.set]);
    }
    return sets;
  }

  /** Each board's images floor: the highest minFwVersion of the releases that shipped the models and vision images it
   *  holds; an image no release shipped, as one flashed by make, sets none (KEHOACH 10.10). Only firmware older than the
   *  board's can fall under it, so a newer step is judged without it. */
  private async floorsOf(devices: Imaged[]): Promise<Map<string, string>> {
    const versions = new Set(devices.flatMap((device) => [device.modelsVersion, device.visionVersion]).filter((one) => one !== null));
    if (versions.size === 0) {
      return new Map();
    }
    const shipped = await this.db.release.findMany({
      where: { kind: { in: ["MODELS", "VISION"] }, version: { in: [...versions] }, minFwVersion: { not: null } },
      select: { kind: true, chip: true, board: true, version: true, minFwVersion: true },
    });
    const key = (kind: Release["kind"], chip: string | null, board: string | null, version: string | null) => `${kind}|${chip}|${board}|${version}`;
    const needs = new Map(shipped.map((one) => [key(one.kind, one.chip, one.board, one.version), one.minFwVersion as string]));
    const floors = new Map<string, string>();
    for (const device of devices) {
      for (const need of [needs.get(key("MODELS", device.chip, device.board, device.modelsVersion)), needs.get(key("VISION", device.chip, device.board, device.visionVersion))]) {
        const highest = floors.get(device.deviceId);
        if (need && (!highest || !atLeast(highest, need))) {
          floors.set(device.deviceId, need);
        }
      }
    }
    return floors;
  }

  private boardFields(device: Held): Pick<ReleaseBoardRowView, "deviceId" | "name" | "online" | "fwVersion" | "modelsVersion" | "visionVersion"> {
    const { deviceId, name, online, fwVersion, modelsVersion, visionVersion } = device;
    return { deviceId, name, online, fwVersion, modelsVersion, visionVersion };
  }

  private async targetRows(releaseId: string, search?: string): Promise<ReleaseBoardRowView[]> {
    const release = await this.db.release.findUnique({ where: { id: releaseId } });
    if (!release) {
      throw new NotFoundException("RELEASE_NOT_FOUND");
    }
    const ids = search?.trim() ? await this.matching(search.trim()) : null;
    const devices = await this.db.device.findMany({
      where: { chip: release.chip, board: release.board, status: "ACTIVE", ...(ids ? { id: { in: ids } } : {}) },
      orderBy: { deviceId: "asc" },
      include: HELD_WITH,
    });
    const [floors, sets] = await Promise.all([this.floorsOf(release.kind === "FIRMWARE" ? devices : []), this.setsOf(release.kind === "VISION" ? devices : [])]);
    const now = Date.now();
    return devices.map((device) => {
      const offer = this.offerOf(device, now);
      const refusal = this.refusal(device, release, now, false, guardOf(device, floors, sets));
      return { ...this.boardFields(device), offer: offer?.release.id === release.id ? offer : null, refusal };
    });
  }

  private async matching(term: string): Promise<string[]> {
    const found = await this.db.$queryRaw<{ id: string }[]>`
      SELECT d."id" FROM "Device" d
       WHERE ${codeHas(Prisma.sql`d."deviceId"`, term)}
          OR ${foldedHas(Prisma.sql`coalesce(d."name", '')`, term)}`;
    return found.map((one) => one.id);
  }

  private pathOf(releaseId: string, deviceId: string): string {
    return `/releases/${releaseId}/image/${deviceId}`;
  }

  // Staff alone hear it: no owner is named, so no USER's socket matches.
  private announce(deviceId: string): void {
    this.bus.emit(BOARD_FEED, { feed: "rollout", deviceId, ownerId: null, active: true, body: {} } satisfies BoardFeed);
  }
}

function briefOf(release: Target): OfferView["release"] {
  return { id: release.id, kind: release.kind, version: release.version };
}

function fleetReleaseOf(release: Release): FleetReleaseView {
  return { ...briefOf(release), createdAt: release.createdAt.toISOString(), note: release.note };
}

// Done is running the release, offered or not; the other groups read this release's offer.
function matches(row: ReleaseBoardRowView, show: ReleaseBoardShow | undefined): boolean {
  switch (show) {
    case undefined:
      return true;
    case "offerable":
      return row.refusal === null;
    case "done":
      return row.refusal === "RELEASE_ALREADY_RUNNING";
    default:
      return row.offer !== null && GROUP[row.offer.state] === show;
  }
}

function guardOf(device: Pick<Device, "deviceId">, floors: Map<string, string>, sets: Map<string, ActivitySetPayload[]>): Guard {
  return { imagesFloor: floors.get(device.deviceId), sets: sets.get(device.deviceId) };
}

// A vision image whose class list is unknown, as one shipped before the list was kept, is let through.
function emptiesPictures(release: Release, sets: ActivitySetPayload[] | undefined): boolean {
  const classes = (release.contents as unknown as ReleaseContents | null)?.vision?.classes;
  if (!classes || !sets) {
    return false;
  }
  const known = new Set(classes);
  return sets.some((set) => emptiedWorks(picturesOfSet(set), known).length > 0);
}
