// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/sensors.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Board C's peripherals beside the camera. A device that failed at boot leaves its object out; utcMs is the Unix ms of the reading once the board has a clock, from GPS or the host; gps carries hdopE1 and fixQuality when GGA has them, mode when RMC has it, all unfiltered, and speedCmS, the receiver's own speed over ground, when the latest RMC with a fix has it. With hasFix, latE7 and lonE7 are the place the board holds while it stands or its latest kept fix while it moves, moving says which of the two it is, and stillS, there only while the board stands, is how long that place has been held (KEHOACH 3.19). */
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
