// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/sensors.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Board C's peripherals beside the camera. A device that failed at boot leaves its object out; utcMs is the Unix ms of the reading once the board has a clock, from GPS or the host; gps carries hdopE1 and fixQuality when GGA has them, mode when RMC has it, all unfiltered, and speedCmS, the receiver's own speed over ground, when the latest RMC with a fix has it. With hasFix, latE7 and lonE7 are the place the board holds while it stands or its latest kept fix while it moves, moving says which of the two it is, and stillS, there only while the board stands, is how long that place has been held (KEHOACH 3.19). place is the helmet camera's fused place of KEHOACH 3.20: hasFix with latE7, lonE7 and accuracyDm, the radius holding 68 % of its error; source FUSED while a fix kept within nav.fuse.fused_s backs it, STEPS while steps carry it without one, GPS on the GPS-only path of a board without a working IMU, which leaves motion, steps, course and camera out; motion, the wearer's state, and stillS while resting; steps since boot; courseDe1 with courseAccDe1 once the walking or riding course is known; camera with the picture's pitchDe1 and rollDe1, and azimuthDe1 with azimuthAccDe1 when the camera's heading is sure enough; altDm with altAccDm once a GGA gave an altitude. */
export interface SensorsPayload {
  deviceId: string;
  boot: number;
  uptimeS: number;
  utcMs?: number;
  gps: {
    hasFix: boolean;
    latE7: number;
    lonE7: number;
    satellites: number;
    inView: number;
    antennaOpen: boolean;
    hdopE1?: number;
    fixQuality?: number;
    mode?: string;
    moving?: boolean;
    speedCmS?: number;
    stillS?: number;
  };
  place?: {
    hasFix: boolean;
    latE7: number;
    lonE7: number;
    accuracyDm: number;
    source: "FUSED" | "STEPS" | "GPS";
    motion?: "STILL" | "STAND" | "WALK" | "RUN" | "RIDE" | "MOVE";
    stillS?: number;
    steps?: number;
    courseDe1?: number;
    courseAccDe1?: number;
    camera?: {
      pitchDe1: number;
      rollDe1: number;
      azimuthDe1?: number;
      azimuthAccDe1?: number;
    };
    altDm?: number;
    altAccDm?: number;
  };
  ir: {
    active: boolean;
    hits: number;
  };
  motion?: {
    accelMg: number[];
    gyroDpsE1: number[];
    tempCE1: number;
  };
  adc?: {
    channelsMv: number[];
  };
}

export const sensorsSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  boot: z.number().int().min(0).max(4294967295),
  uptimeS: z.number().int().min(0).max(4294967295),
  utcMs: z.number().int().min(0).max(9007199254740991).optional(),
  gps: z.strictObject({
    hasFix: z.boolean(),
    latE7: z.number().int().min(-900000000).max(900000000),
    lonE7: z.number().int().min(-1800000000).max(1800000000),
    satellites: z.number().int().min(0).max(255),
    inView: z.number().int().min(0).max(255),
    antennaOpen: z.boolean(),
    hdopE1: z.number().int().min(0).max(9999).optional(),
    fixQuality: z.number().int().min(0).max(9).optional(),
    mode: z.string().max(1).regex(new RegExp("^[A-Z]$", "u")).optional(),
    moving: z.boolean().optional(),
    speedCmS: z.number().int().min(0).max(65535).optional(),
    stillS: z.number().int().min(0).max(2147483647).optional(),
  }),
  place: z.strictObject({
    hasFix: z.boolean(),
    latE7: z.number().int().min(-900000000).max(900000000),
    lonE7: z.number().int().min(-1800000000).max(1800000000),
    accuracyDm: z.number().int().min(0).max(1000000),
    source: z.enum(["FUSED", "STEPS", "GPS"]),
    motion: z.enum(["STILL", "STAND", "WALK", "RUN", "RIDE", "MOVE"]).optional(),
    stillS: z.number().int().min(0).max(2147483647).optional(),
    steps: z.number().int().min(0).max(2147483647).optional(),
    courseDe1: z.number().int().min(0).max(3599).optional(),
    courseAccDe1: z.number().int().min(0).max(1800).optional(),
    camera: z.strictObject({
      pitchDe1: z.number().int().min(-900).max(900),
      rollDe1: z.number().int().min(-1800).max(1800),
      azimuthDe1: z.number().int().min(0).max(3599).optional(),
      azimuthAccDe1: z.number().int().min(0).max(1800).optional(),
    }).optional(),
    altDm: z.number().int().min(-100000).max(1000000).optional(),
    altAccDm: z.number().int().min(0).max(1000000).optional(),
  }).optional(),
  ir: z.strictObject({
    active: z.boolean(),
    hits: z.number().int().min(0).max(4294967295),
  }),
  motion: z.strictObject({
    accelMg: z.array(z.number().int().min(-32768).max(32767)).min(3).max(3),
    gyroDpsE1: z.array(z.number().int().min(-32768).max(32767)).min(3).max(3),
    tempCE1: z.number().int().min(-32768).max(32767),
  }).optional(),
  adc: z.strictObject({
    channelsMv: z.array(z.number().int().min(-32768).max(32767)).min(4).max(4),
  }).optional(),
}) satisfies z.ZodType<SensorsPayload>;
