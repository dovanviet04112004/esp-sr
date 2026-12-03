// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/heartbeat.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Health of a board every heartbeat_interval_s: memory, dropped frames, queue peaks. */
export interface HeartbeatPayload {
  deviceId: string;
  fw: string;
  models?: string;
  uptimeS: number;
  heapInternalFree: number;
  heapInternalMin: number;
  heapPsramFree?: number;
  heapPsramMin?: number;
  dmaOverflows: number;
  framesDropped: number;
  cleanDropped: number;
  eventsDropped: number;
  streamDropped?: number;
  qCleanPeak?: number;
  jsonArenaPeak?: number;
  rssiDbm?: number;
  coreLoadPct?: number[];
  ts?: number;
}

export const heartbeatSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  fw: z.string().max(32).regex(new RegExp("^[0-9A-Za-z._+-]{1,32}$", "u")),
  models: z.string().max(32).regex(new RegExp("^[0-9A-Za-z._+-]{1,32}$", "u")).optional(),
  uptimeS: z.number().int().min(0).max(4294967295),
  heapInternalFree: z.number().int().min(0).max(4294967295),
  heapInternalMin: z.number().int().min(0).max(4294967295),
  heapPsramFree: z.number().int().min(0).max(4294967295).optional(),
  heapPsramMin: z.number().int().min(0).max(4294967295).optional(),
  dmaOverflows: z.number().int().min(0).max(4294967295),
  framesDropped: z.number().int().min(0).max(4294967295),
  cleanDropped: z.number().int().min(0).max(4294967295),
  eventsDropped: z.number().int().min(0).max(4294967295),
  streamDropped: z.number().int().min(0).max(4294967295).optional(),
  qCleanPeak: z.number().int().min(0).max(65535).optional(),
  jsonArenaPeak: z.number().int().min(0).max(262144).optional(),
  rssiDbm: z.number().int().min(-127).max(0).optional(),
  coreLoadPct: z.array(z.number().int().min(0).max(100)).max(2).optional(),
  ts: z.number().int().min(0).max(4294967295).optional(),
}) satisfies z.ZodType<HeartbeatPayload>;
