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
import type { StatusPayload } from "../../common/generated/status.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS, type AuditAction } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { BOARD_FEED, type BoardFeed } from "../devices/devices.feed.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import { MqttService } from "../mqtt/mqtt.service.js";
import {
  RELEASE_BOARD_SHOWS,
  type BoardUpdateView,
  type FleetTargetView,
  type ListReleaseBoardsDto,
  type ListRolloutsDto,
  type NewestReleaseView,
  type OfferResultView,
  type OfferView,
  type ReleaseBoardCountsView,
  type ReleaseBoardRowView,
  type ReleaseBoardShow,
  type RolloutCountsView,
  type RolloutRowView,
  type RolloutShow,
  type RolloutState,
} from "./dto/rollout.dto.js";
import { RELEASE_BUCKETS } from "./releases.service.js";

const MS_PER_S = 1000;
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
  "fwVersion" | "modelsVersion" | "visionVersion" | "otaOfferedAt" | "otaLinkExpiresAt" | "otaReportFw" | "otaReportResult" | "otaReportAt"
>;
type Target = Pick<Release, "id" | "kind" | "version">;
type Held = Device & { otaRelease: Release | null; otaOfferedBy: { id: string; name: string } | null };
type Newest = Partial<Record<Release["kind"], Release>>;
// Firmware first: a models or vision image may need the firmware that comes with it (KEHOACH 10.10).
const STEP_ORDER = ["FIRMWARE", "MODELS", "VISION"] as const;

/** The release that brings a board one step on: the newest firmware, then the newest models, then the newest vision image. */
function stepOf(device: Pick<Device, "fwVersion" | "modelsVersion" | "visionVersion">, newest: Newest): Release | null {
  for (const release of STEP_ORDER.map((kind) => newest[kind])) {
    if (release && !runs(device, release)) {
      return release;
    }
  }
  return null;
}

/** Whether the board runs the release: fw for firmware, the models image for models, the vision image for vision. */
function runs(device: Pick<Device, "fwVersion" | "modelsVersion" | "visionVersion">, release: Pick<Release, "kind" | "version">): boolean {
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
    return { state: "UPDATING", reason: failure, busy: linkLive };
  }
  return failure ? { state: "FAILED", reason: failure, busy: false } : { state: "INTERRUPTED", reason: null, busy: false };
}

/** Offers of releases to boards, their states, and the files the offers link to (KEHOACH 10.10). */
@Injectable()
export class RolloutsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(RolloutsService.name);
  private readonly waitMs: number;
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
    config: ConfigService<Env, true>,
  ) {
    this.waitMs = config.get("OTA_WAIT_SECONDS", { infer: true }) * MS_PER_S;
    this.baseUrl = config.get("BOARD_API_URL", { infer: true });
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), REOFFER_EVERY_S * MS_PER_S);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Offer release to each named board that may take it now; the rest come back with the reason (KEHOACH 10.10). */
  async offer(releaseId: string, deviceIds: string[], viewer: Viewer): Promise<OfferResultView> {
    const release = await this.releaseOf(releaseId);
    const wanted = [...new Set(deviceIds)];
    const devices = await this.db.device.findMany({ where: { deviceId: { in: wanted } }, include: HELD_WITH });
    const byId = new Map(devices.map((one) => [one.deviceId, one]));
    const missing = wanted.filter((one) => !byId.has(one)).map((deviceId) => ({ deviceId, code: "DEVICE_NOT_FOUND" }));
    const done = await this.offerEach(devices.map((device) => ({ device, release })), viewer.userId);
    return { offered: done.offered, refused: [...missing, ...done.refused] };
  }

  /** Offer release to every board of its chip and board that may take it now, as a release's page asks (KEHOACH 10.10). */
  async offerAll(releaseId: string, viewer: Viewer): Promise<OfferResultView> {
    const release = await this.releaseOf(releaseId);
    const devices = await this.targetDevices(release.chip, release.board);
    const now = Date.now();
    const open = devices.filter((device) => this.refusal(device, release, now) === null);
    return this.offerEach(open.map((device) => ({ device, release })), viewer.userId);
  }

  /** Bring every board of a chip and board one step on: the newest firmware first, then the newest models (KEHOACH 10.10). */
  async updateTarget(chip: string, board: string, viewer: Viewer): Promise<OfferResultView> {
    if (!this.baseUrl) {
      throw new ForbiddenException("OTA_OFF");
    }
    const newest = await this.newestOf(chip, board);
    const pairs = (await this.targetDevices(chip, board)).flatMap((device) => {
      const step = stepOf(device, newest);
      return step ? [{ device, release: step }] : [];
    });
    return this.offerEach(pairs, viewer.userId);
  }

  /** Bring one board one step on, as its Cập nhật card asks. */
  async updateBoard(deviceId: string, viewer: Viewer): Promise<OfferResultView> {
    if (!this.baseUrl) {
      throw new ForbiddenException("OTA_OFF");
    }
    const device = await this.db.device.findUnique({ where: { deviceId }, include: HELD_WITH });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const step = device.chip && device.board ? stepOf(device, await this.newestOf(device.chip, device.board)) : null;
    if (!step) {
      return { offered: [], refused: [{ deviceId, code: "RELEASE_ALREADY_RUNNING" }] };
    }
    return this.offerEach([{ device, release: step }], viewer.userId);
  }

  /** Each chip and board that has releases: its newest firmware and models, and how its boards stand against them. */
  async fleet(): Promise<FleetTargetView[]> {
    const targets = await this.db.release.findMany({ distinct: ["chip", "board"], select: { chip: true, board: true }, orderBy: [{ chip: "asc" }, { board: "asc" }] });
    const now = Date.now();
    const out: FleetTargetView[] = [];
    for (const { chip, board } of targets) {
      const newest = await this.newestOf(chip, board);
      const devices = await this.targetDevices(chip, board);
      const view: FleetTargetView = {
        chip,
        board,
        firmware: newest.FIRMWARE ? briefOf(newest.FIRMWARE) : null,
        models: newest.MODELS ? briefOf(newest.MODELS) : null,
        vision: newest.VISION ? briefOf(newest.VISION) : null,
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
        const step = stepOf(device, newest);
        if (!step) {
          view.current += 1;
          continue;
        }
        const offer = this.offerOf(device, now);
        const code = this.refusal(device, step, now);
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

  /** A board's newest offer and the newest release of each kind for its chip and board, with whether each may go now. */
  async board(deviceId: string): Promise<BoardUpdateView> {
    const device = await this.db.device.findUnique({ where: { deviceId }, include: HELD_WITH });
    if (!device) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const now = Date.now();
    const newest: NewestReleaseView[] = [];
    if (device.chip && device.board) {
      for (const kind of STEP_ORDER) {
        const release = await this.db.release.findFirst({
          where: { kind, chip: device.chip, board: device.board },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
        if (release) {
          newest.push({
            release: { id: release.id, kind: release.kind, version: release.version },
            createdAt: release.createdAt.toISOString(),
            note: release.note,
            refusal: this.refusal(device, release, now),
          });
        }
      }
    }
    return { enabled: this.baseUrl !== undefined, offer: this.offerOf(device, now), newest };
  }

  /** Each board's newest offer, newest first, filtered by how it stands; the states are read here, not stored. */
  async list(query: ListRolloutsDto): Promise<{ rows: RolloutRowView[]; total: number }> {
    const now = Date.now();
    const rows = (await this.offered(query.search))
      .map((device) => ({ device, offer: this.offerOf(device, now) }))
      .filter((one): one is { device: Held; offer: OfferView } => one.offer !== null)
      .filter((one) => !query.show || GROUP[one.offer.state] === query.show);
    return {
      rows: rows.slice(query.skip, query.skip + query.take).map(({ device, offer }) => ({
        ...this.boardFields(device),
        chip: device.chip,
        board: device.board,
        offer,
      })),
      total: rows.length,
    };
  }

  async counts(): Promise<RolloutCountsView> {
    const now = Date.now();
    const counts: RolloutCountsView = { all: 0, active: 0, done: 0, failed: 0 };
    for (const device of await this.offered()) {
      const offer = this.offerOf(device, now);
      if (offer) {
        counts.all += 1;
        counts[GROUP[offer.state]] += 1;
      }
    }
    return counts;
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
    const heard = await this.db.device.updateMany({
      where: { deviceId: message.deviceId, otaReleaseId: { not: null }, otaOfferedAt: { lt: message.receivedAt } },
      data: { otaReportFw: message.payload.fw ?? null, otaReportResult: message.payload.lastOtaResult ?? null, otaReportAt: message.receivedAt },
    });
    if (heard.count === 0) {
      return;
    }
    this.announce(message.deviceId);
    if (message.payload.fw?.startsWith(RECOVERY_FW)) {
      await this.reofferStale({ deviceId: message.deviceId }).catch((error: Error) =>
        this.log.error(`re-offer to ${message.deviceId} failed: ${error.message}`),
      );
    }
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

  private targetDevices(chip: string, board: string): Promise<Held[]> {
    return this.db.device.findMany({ where: { chip, board, status: "ACTIVE" }, orderBy: { deviceId: "asc" }, include: HELD_WITH });
  }

  // Each pair goes when its board may take it now; one that cannot comes back with the reason.
  private async offerEach(pairs: { device: Held; release: Release }[], actorId: string): Promise<OfferResultView> {
    const now = Date.now();
    const offered: string[] = [];
    const refused: OfferResultView["refused"] = [];
    for (const { device, release } of pairs) {
      const code = this.refusal(device, release, now);
      if (code) {
        refused.push({ deviceId: device.deviceId, code });
        continue;
      }
      try {
        if (await this.send(release, device, actorId, AUDIT_ACTIONS.RELEASE_OFFER)) {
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
      if (device.otaRelease && !runs(device, device.otaRelease)) {
        await this.send(device.otaRelease, device, undefined, AUDIT_ACTIONS.RELEASE_REOFFER);
      }
    }
  }

  // Why release may not go to device now, or null; the order puts the reason a person can act on first.
  private refusal(device: Held, release: Release, nowMs: number): string | null {
    if (device.status !== "ACTIVE") {
      return "DEVICE_NOT_ACTIVE";
    }
    if (device.chip !== release.chip || device.board !== release.board) {
      return "RELEASE_WRONG_TARGET";
    }
    if (runs(device, release)) {
      return "RELEASE_ALREADY_RUNNING";
    }
    if (release.kind !== "FIRMWARE" && release.minFwVersion && !atLeast(device.fwVersion, release.minFwVersion)) {
      return "RELEASE_NEEDS_FIRMWARE";
    }
    if (this.offerOf(device, nowMs)?.busy) {
      return "OTA_IN_PROGRESS";
    }
    return device.online ? null : "DEVICE_OFFLINE";
  }

  /** Take the board's one offer slot, then publish down/ota; false when another offer took it first. The write is
   *  conditioned on the offer read, so two presses at once cannot both send, and a publish that fails gives the slot back. */
  private async send(release: Release, device: Device, actorId: string | undefined, action: AuditAction): Promise<boolean> {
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
    return true;
  }

  private offerOf(device: Held, nowMs: number): OfferView | null {
    const release = device.otaRelease;
    if (!release || !device.otaOfferedAt || !device.otaLinkExpiresAt) {
      return null;
    }
    return {
      release: briefOf(release),
      ...offerState(device, release, nowMs, this.waitMs),
      offeredAt: device.otaOfferedAt.toISOString(),
      offeredBy: device.otaOfferedBy,
      linkExpiresAt: device.otaLinkExpiresAt.toISOString(),
    };
  }

  private boardFields(device: Held): Pick<ReleaseBoardRowView, "deviceId" | "name" | "online" | "fwVersion" | "modelsVersion"> {
    return { deviceId: device.deviceId, name: device.name, online: device.online, fwVersion: device.fwVersion, modelsVersion: device.modelsVersion };
  }

  // Boards holding an offer, newest offer first, matched in SQL; a fleet's offers are few enough to state in memory.
  private async offered(search?: string): Promise<Held[]> {
    const ids = search?.trim() ? await this.matching(search.trim(), true) : null;
    return this.db.device.findMany({
      where: { otaReleaseId: { not: null }, ...(ids ? { id: { in: ids } } : {}) },
      orderBy: [{ otaOfferedAt: "desc" }, { deviceId: "asc" }],
      include: HELD_WITH,
    });
  }

  private async targetRows(releaseId: string, search?: string): Promise<ReleaseBoardRowView[]> {
    const release = await this.db.release.findUnique({ where: { id: releaseId } });
    if (!release) {
      throw new NotFoundException("RELEASE_NOT_FOUND");
    }
    const ids = search?.trim() ? await this.matching(search.trim(), false) : null;
    const devices = await this.db.device.findMany({
      where: { chip: release.chip, board: release.board, status: "ACTIVE", ...(ids ? { id: { in: ids } } : {}) },
      orderBy: { deviceId: "asc" },
      include: HELD_WITH,
    });
    const now = Date.now();
    return devices.map((device) => {
      const offer = this.offerOf(device, now);
      return { ...this.boardFields(device), offer: offer?.release.id === release.id ? offer : null, refusal: this.refusal(device, release, now) };
    });
  }

  private async matching(term: string, withVersion: boolean): Promise<string[]> {
    const version = withVersion ? Prisma.sql`OR ${codeHas(Prisma.sql`coalesce(r."version", '')`, term)}` : Prisma.empty;
    const found = await this.db.$queryRaw<{ id: string }[]>`
      SELECT d."id" FROM "Device" d LEFT JOIN "Release" r ON r."id" = d."otaReleaseId"
       WHERE ${codeHas(Prisma.sql`d."deviceId"`, term)}
          OR ${foldedHas(Prisma.sql`coalesce(d."name", '')`, term)}
          ${version}`;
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
