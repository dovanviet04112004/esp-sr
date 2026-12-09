import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { type Motion, type PlaceSource, Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import {
  readTrack,
  TRACK_FLAG_ALT,
  TRACK_FLAG_MOVING,
  TRACK_LINK_POINTS,
  TRACK_MOTION_LOST,
  TRACK_MOTIONS,
  TRACK_SOURCES,
  type TrackPointRecord,
  type TrackStopRecord,
} from "../../common/generated/sensing.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import type { JourneyLegView, JourneyView, LegKind } from "./dto/journey.dto.js";

const MS_PER_S = 1000;
const S_PER_HOUR = 3600;
const MS_PER_DAY = 86_400_000;
const E7 = 1e7;
const LAT_E7_MAX = 900_000_000;
const LON_E7_MAX = 1_800_000_000;
const ACCURACY_DM_MAX = 1_000_000;
const INT_MAX = 2_147_483_647;
const EARTH_RADIUS_M = 6_371_008.8;
const RAD_PER_DEG = Math.PI / 180;
const MAPS_SEARCH = "https://www.google.com/maps/search/?api=1&query=";
const MAPS_DIRECTIONS = "https://www.google.com/maps/dir/?api=1";

export interface TrackBoard {
  deviceId: string;
  ownerId: string | null;
}

export interface TrackKept {
  points: number;
  stops: number;
  refused: number;
  placed: number;
}

export interface StopPlace {
  latE7: number;
  lonE7: number;
  accuracyDm: number;
}

interface HeldPoint {
  at: Date;
  latE7: number;
  lonE7: number;
  motion: Motion | null;
  moving: boolean | null;
}

interface HeldStop extends StopPlace {
  stillFrom: Date | null;
  stillTo: Date | null;
}

// A board's numbers are checked before they are kept (CLAUDE.md 4.4): a place on the globe, an accuracy it can report.
function placeOk(latE7: number, lonE7: number, accuracyDm: number): boolean {
  return Math.abs(latE7) <= LAT_E7_MAX && Math.abs(lonE7) <= LON_E7_MAX && accuracyDm <= ACCURACY_DM_MAX;
}

// A UTC instant as a timestamp(3) without zone, how Prisma stores them.
function utc(at: Date): string {
  return at.toISOString().replace("T", " ").replace("Z", "");
}

function metresBetween(a: HeldPoint, b: HeldPoint): number {
  const lat1 = (a.latE7 / E7) * RAD_PER_DEG;
  const lat2 = (b.latE7 / E7) * RAD_PER_DEG;
  const dLat = lat2 - lat1;
  const dLon = ((b.lonE7 - a.lonE7) / E7) * RAD_PER_DEG;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function legKind(point: HeldPoint): LegKind {
  if (point.motion === null) {
    return point.moving ? "MOVE" : "STOP";
  }
  return point.motion === "STILL" || point.motion === "STAND" ? "STOP" : point.motion;
}

function degrees(latE7: number, lonE7: number): string {
  return `${latE7 / E7},${lonE7 / E7}`;
}

// At most count points, evenly over the leg, its first and last always among them.
function spread<T>(items: T[], count: number): T[] {
  if (items.length <= count) {
    return items;
  }
  return Array.from({ length: count }, (_, i) => items[Math.round((i * (items.length - 1)) / (count - 1))] as T);
}

function directions(kind: LegKind, points: HeldPoint[]): string {
  const shown = spread(points, TRACK_LINK_POINTS);
  const first = shown[0] as HeldPoint;
  const last = shown[shown.length - 1] as HeldPoint;
  const query = new URLSearchParams({
    origin: degrees(first.latE7, first.lonE7),
    destination: degrees(last.latE7, last.lonE7),
    travelmode: kind === "RIDE" ? "driving" : "walking",
  });
  const between = shown.slice(1, -1);
  if (between.length > 0) {
    query.set("waypoints", between.map((one) => degrees(one.latE7, one.lonE7)).join("|"));
  }
  return `${MAPS_DIRECTIONS}&${query.toString()}`;
}

/** The walked track of KEHOACH 3.20: TRK files into TrackPoint, captures at a stop moved to its averaged place, and the
 *  journey's legs for the board page. */
@Injectable()
export class TrackService {
  private readonly log = new Logger(TrackService.name);
  private readonly keepDays: number;

  constructor(
    private readonly db: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.keepDays = config.get("SENSOR_KEEP_DAYS", { infer: true });
  }

  /** Keep one TRK file's records; null when the bytes are not a track file. Records already held are skipped. */
  async ingest(board: TrackBoard, bytes: Uint8Array): Promise<TrackKept | null> {
    const file = readTrack(bytes);
    if (!file) {
      return null;
    }
    const now = Date.now();
    const fresh = (ms: number) => ms >= now - this.keepDays * MS_PER_DAY && ms <= now + MS_PER_DAY;
    const points = file.points.filter(
      (one) => fresh(one.utc_ms) && placeOk(one.lat_e7, one.lon_e7, one.accuracy_dm) && one.steps <= INT_MAX,
    );
    const stops = file.stops.filter(
      (one) =>
        fresh(one.start_utc_ms) && fresh(one.end_utc_ms) && one.start_utc_ms <= one.end_utc_ms && placeOk(one.lat_e7, one.lon_e7, one.accuracy_dm),
    );
    const boot = BigInt(file.header.boot);
    const rows = [
      ...points.map((one) => this.pointRow(board, boot, one)),
      ...stops.map((one) => this.stopRow(board, boot, one)),
    ];
    await this.ensureMonths(rows.map((row) => row.at as Date));
    if (rows.length > 0) {
      await this.db.trackPoint.createMany({ data: rows, skipDuplicates: true });
    }
    let placed = 0;
    for (const stop of stops) {
      placed += await this.placeCaptures(board.deviceId, stop);
    }
    if (file.torn) {
      this.log.warn(`track B${file.header.boot}/${file.header.file_seq} of ${board.deviceId} ends inside a record`);
    }
    return { points: points.length, stops: stops.length, refused: file.points.length + file.stops.length - rows.length, placed };
  }

  /** The closing point of a stop the capture was taken in, when one is held; the best placed of several. */
  stopAt(deviceId: string, takenAt: Date, tx: Prisma.TransactionClient = this.db): Promise<StopPlace | null> {
    return tx.trackPoint.findFirst({
      where: { deviceId, kind: "STOP", at: { gte: takenAt }, stillFrom: { lte: takenAt } },
      orderBy: { accuracyDm: "asc" },
      select: { latE7: true, lonE7: true, accuracyDm: true },
    });
  }

  /** A board's legs over the last hours, newest first. @throws NotFoundException DEVICE_NOT_FOUND */
  async journey(deviceId: string, hours: number, viewer: Viewer): Promise<JourneyView> {
    if ((await this.db.device.count({ where: { deviceId } })) === 0) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const to = new Date();
    const from = new Date(to.getTime() - hours * S_PER_HOUR * MS_PER_S);
    // A USER reads only what the board recorded while it was theirs (KEHOACH 10.7).
    const mine = viewer.role === "USER" ? { ownerId: viewer.userId } : {};
    const [points, stops, shots] = await Promise.all([
      this.db.trackPoint.findMany({
        where: { deviceId, kind: "POINT", at: { gte: from }, ...mine },
        orderBy: [{ at: "asc" }, { id: "asc" }],
        select: { at: true, latE7: true, lonE7: true, motion: true, moving: true },
      }),
      this.db.trackPoint.findMany({
        where: { deviceId, kind: "STOP", at: { gte: from }, ...mine },
        orderBy: [{ at: "asc" }, { id: "asc" }],
        select: { latE7: true, lonE7: true, accuracyDm: true, stillFrom: true, stillTo: true },
      }),
      this.db.capture.findMany({ where: { deviceId, takenAt: { gte: from }, ...mine }, select: { takenAt: true } }),
    ]);
    const taken = shots.flatMap((one) => (one.takenAt ? [one.takenAt.getTime()] : []));
    return { from: from.toISOString(), to: to.toISOString(), points: points.length, legs: this.legsOf(points, stops, taken) };
  }

  private legsOf(points: HeldPoint[], stops: HeldStop[], taken: number[]): JourneyLegView[] {
    const groups: { kind: LegKind; points: HeldPoint[] }[] = [];
    for (const point of points) {
      const kind = legKind(point);
      const last = groups[groups.length - 1];
      if (last && last.kind === kind) {
        last.points.push(point);
      } else {
        groups.push({ kind, points: [point] });
      }
    }
    const used = new Set<HeldStop>();
    const legs = groups.map((group, i) => {
      const first = group.points[0] as HeldPoint;
      const end = group.points[group.points.length - 1] as HeldPoint;
      const until = groups[i + 1]?.points[0]?.at ?? end.at;
      if (group.kind !== "STOP") {
        let metres = 0;
        group.points.slice(1).forEach((point, j) => (metres += metresBetween(group.points[j] as HeldPoint, point)));
        const link = group.points.length > 1 ? directions(group.kind, group.points) : MAPS_SEARCH + encodeURIComponent(degrees(end.latE7, end.lonE7));
        return this.leg(group.kind, first.at, until, metres, end, null, link, taken);
      }
      const stop = stops.find((one) => !used.has(one) && one.stillFrom && one.stillTo && one.stillFrom < until && one.stillTo > first.at);
      if (stop) {
        used.add(stop);
      }
      const place = stop ?? end;
      return this.leg("STOP", stop?.stillFrom ?? first.at, stop?.stillTo ?? until, 0, place, stop?.accuracyDm ?? null, this.search(place), taken);
    });
    for (const stop of stops) {
      if (!used.has(stop) && stop.stillFrom && stop.stillTo) {
        legs.push(this.leg("STOP", stop.stillFrom, stop.stillTo, 0, stop, stop.accuracyDm, this.search(stop), taken));
      }
    }
    return legs.sort((a, b) => b.from.localeCompare(a.from));
  }

  private search(place: { latE7: number; lonE7: number }): string {
    return MAPS_SEARCH + encodeURIComponent(degrees(place.latE7, place.lonE7));
  }

  private leg(
    kind: LegKind,
    from: Date,
    to: Date,
    metres: number,
    place: { latE7: number; lonE7: number },
    accuracyDm: number | null,
    link: string,
    taken: number[],
  ): JourneyLegView {
    return {
      kind,
      from: from.toISOString(),
      to: to.toISOString(),
      seconds: Math.max(0, Math.round((to.getTime() - from.getTime()) / MS_PER_S)),
      metres: Math.round(metres),
      captures: taken.filter((ms) => ms >= from.getTime() && ms <= to.getTime()).length,
      latE7: place.latE7,
      lonE7: place.lonE7,
      accuracyDm,
      link,
    };
  }

  private pointRow(board: TrackBoard, boot: bigint, one: TrackPointRecord): Prisma.TrackPointCreateManyInput {
    return {
      deviceId: board.deviceId,
      at: new Date(one.utc_ms),
      kind: "POINT",
      boot,
      latE7: one.lat_e7,
      lonE7: one.lon_e7,
      accuracyDm: one.accuracy_dm,
      altDm: (one.flags & TRACK_FLAG_ALT) !== 0 ? one.alt_dm : null,
      motion: one.motion === TRACK_MOTION_LOST ? null : ((TRACK_MOTIONS[one.motion] as Motion | undefined) ?? null),
      source: (TRACK_SOURCES[one.source] as PlaceSource | undefined) ?? null,
      moving: (one.flags & TRACK_FLAG_MOVING) !== 0,
      steps: one.steps,
      ownerId: board.ownerId,
    };
  }

  private stopRow(board: TrackBoard, boot: bigint, one: TrackStopRecord): Prisma.TrackPointCreateManyInput {
    return {
      deviceId: board.deviceId,
      at: new Date(one.end_utc_ms),
      kind: "STOP",
      boot,
      latE7: one.lat_e7,
      lonE7: one.lon_e7,
      accuracyDm: one.accuracy_dm,
      stillFrom: new Date(one.start_utc_ms),
      stillTo: new Date(one.end_utc_ms),
      ownerId: board.ownerId,
    };
  }

  // A file sent late may hold a month whose partition is not made yet.
  private async ensureMonths(times: Date[]): Promise<void> {
    const months = new Set(times.map((at) => Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)));
    for (const month of months) {
      await this.db.$queryRaw`SELECT ensure_month_partition('TrackPoint', ${utc(new Date(month))}::timestamp(3))`;
    }
  }

  // Every capture taken in the stop and placed worse, or not at all, moves to the stop's averaged place (KEHOACH 3.20).
  private async placeCaptures(deviceId: string, stop: TrackStopRecord): Promise<number> {
    const done = await this.db.capture.updateMany({
      where: {
        deviceId,
        takenAt: { gte: new Date(stop.start_utc_ms), lte: new Date(stop.end_utc_ms) },
        OR: [{ placeAccuracyDm: null }, { placeAccuracyDm: { gt: stop.accuracy_dm } }],
      },
      data: { latE7: stop.lat_e7, lonE7: stop.lon_e7, placeAccuracyDm: stop.accuracy_dm },
    });
    return done.count;
  }
}
