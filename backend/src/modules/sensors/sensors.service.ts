import { Injectable, NotFoundException } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { SensorsPayload } from "../../common/generated/sensors.js";
import { PrismaService } from "../../database/prisma.service.js";
import { BOARD_EVENT, type BoardMessage } from "../mqtt/mqtt.events.js";
import type { SensorSeriesView } from "./dto/sensors.dto.js";

const MS_PER_S = 1000;
const S_PER_HOUR = 3600;
const E7 = 1e7;
const TENTHS = 10;
// A window splits into about this many buckets, enough for a line across a phone.
const BUCKETS = 288;
// Never finer than report_s of contracts/vision.yaml: a bucket under it would hold no report.
const BUCKET_MIN_S = 10;
const ADC_CHANNELS = 4;
const SHOTS_SHOWN = 200;
// A handler that throws reaches the bridge, which retries the message rather than lose it (KEHOACH 10.6).
const LOUD = { suppressErrors: false } as const;

interface Bucket {
  bucket: Date;
  temp: number | null;
  hits: bigint | null;
  active: number | null;
  adc1: number | null;
  adc2: number | null;
  adc3: number | null;
  adc4: number | null;
  sats: number | null;
  open: boolean | null;
}

/** Board C's sensor series (KEHOACH 10.6): every up/sensors of a board taken in kept as a row, and read back in buckets. */
@Injectable()
export class SensorsService {
  constructor(private readonly db: PrismaService) {}

  // A board not taken in keeps only its latest report, in the snapshot the devices module writes.
  @OnEvent(BOARD_EVENT.sensors, LOUD)
  async onSensors(message: BoardMessage<SensorsPayload>): Promise<void> {
    const device = await this.db.device.findUnique({ where: { deviceId: message.deviceId }, select: { status: true, ownerId: true } });
    if (device?.status !== "ACTIVE") {
      return;
    }
    const { gps, place, ir, motion, adc } = message.payload;
    // The fused place of KEHOACH 3.20 is where the board is when the report carries it; older firmware sends gps only.
    const where = place ?? gps;
    await this.db.sensorReading.create({
      data: {
        deviceId: message.deviceId,
        at: message.receivedAt,
        ownerId: device.ownerId,
        hasFix: where?.hasFix ?? null,
        latE7: where?.latE7 ?? null,
        lonE7: where?.lonE7 ?? null,
        satellites: gps?.satellites ?? null,
        inView: gps?.inView ?? null,
        hdopE1: gps?.hdopE1 ?? null,
        antennaOpen: gps?.antennaOpen ?? null,
        speedCmS: gps?.speedCmS ?? null,
        stillS: where?.stillS ?? null,
        accuracyDm: place?.accuracyDm ?? null,
        placeSource: place?.source ?? null,
        motion: place?.motion ?? null,
        steps: place?.steps ?? null,
        irActive: ir?.active ?? null,
        irHits: ir ? BigInt(ir.hits) : null,
        accelMg: motion?.accelMg ?? [],
        gyroDpsE1: motion?.gyroDpsE1 ?? [],
        tempCE1: motion?.tempCE1 ?? null,
        adcMv: adc?.channelsMv ?? [],
      },
    });
  }

  /** The last hours of a board's reports in buckets of about a 288th of the window, and where it was with a fix. */
  async series(deviceId: string, hours: number, viewer: Viewer): Promise<SensorSeriesView> {
    if ((await this.db.device.count({ where: { deviceId } })) === 0) {
      throw new NotFoundException("DEVICE_NOT_FOUND");
    }
    const to = new Date();
    const from = new Date(to.getTime() - hours * S_PER_HOUR * MS_PER_S);
    const bucketS = Math.max(BUCKET_MIN_S, Math.round((hours * S_PER_HOUR) / BUCKETS));
    // A USER reads only what the board reported while it was theirs (KEHOACH 10.7).
    const mine = viewer.role === "USER" ? Prisma.sql`AND "ownerId" = ${viewer.userId}` : Prisma.empty;
    // The hit counter runs since the board started, so a restart inside a bucket would read as a fall.
    const [buckets, places, shots] = await Promise.all([
      this.db.$queryRaw<Bucket[]>`
        SELECT to_timestamp(floor(extract(epoch FROM "at") / ${bucketS}) * ${bucketS}) AS bucket,
               avg("tempCE1")::float8 AS temp,
               greatest(max("irHits") - min("irHits"), 0) AS hits,
               avg(CASE WHEN "irActive" THEN 1 WHEN "irActive" IS NULL THEN NULL ELSE 0 END)::float8 AS active,
               avg("adcMv"[1])::float8 AS adc1, avg("adcMv"[2])::float8 AS adc2, avg("adcMv"[3])::float8 AS adc3, avg("adcMv"[4])::float8 AS adc4,
               max("satellites") AS sats,
               bool_or("antennaOpen") AS open
          FROM "SensorReading"
         WHERE "deviceId" = ${deviceId} AND "at" >= ${from} ${mine}
         GROUP BY 1 ORDER BY 1`,
      this.db.$queryRaw<{ at: Date; latE7: number; lonE7: number }[]>`
        SELECT DISTINCT ON (b) "at", "latE7", "lonE7" FROM (
          SELECT floor(extract(epoch FROM "at") / ${bucketS}) AS b, "at", "latE7", "lonE7"
            FROM "SensorReading"
           WHERE "deviceId" = ${deviceId} AND "at" >= ${from} AND "hasFix" AND "latE7" IS NOT NULL AND "lonE7" IS NOT NULL ${mine}
        ) fixes
         ORDER BY b, "at"`,
      this.db.capture.findMany({
        where: { deviceId, listedAt: { gte: from }, latE7: { not: null }, lonE7: { not: null }, ...(viewer.role === "USER" ? { ownerId: viewer.userId } : {}) },
        orderBy: [{ listedAt: "asc" }, { id: "asc" }],
        take: SHOTS_SHOWN,
        select: { id: true, listedAt: true, latE7: true, lonE7: true },
      }),
    ]);
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      bucketS,
      points: buckets.map((one) => ({
        at: one.bucket.toISOString(),
        tempC: one.temp === null ? null : one.temp / TENTHS,
        irHits: one.hits === null ? null : Number(one.hits),
        irActive: one.active,
        adcMv: [one.adc1, one.adc2, one.adc3, one.adc4].slice(0, ADC_CHANNELS),
        satellites: one.sats,
        antennaOpen: one.open,
      })),
      track: places.map((one) => ({ at: one.at.toISOString(), lat: one.latE7 / E7, lon: one.lonE7 / E7 })),
      shots: shots.map((one) => ({ id: one.id, at: one.listedAt.toISOString(), lat: (one.latE7 ?? 0) / E7, lon: (one.lonE7 ?? 0) / E7 })),
    };
  }
}
