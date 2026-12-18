// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/heartbeat.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Health of a board every heartbeat_interval_s: memory, dropped frames, queue peaks, and the SD card where there is one. commandsVersion and activitiesVersion are the versions of the sets it holds, which tell one sent from one taken (KEHOACH 10.17). */
export interface HeartbeatPayload {
  deviceId: string;
  fw: string;
  models?: string;
  vision?: string;
  chip?: string;
  board?: string;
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
  chipTempC?: number;
  resetReason?: "UNKNOWN" | "POWERON" | "EXT" | "SW" | "PANIC" | "INT_WDT" | "TASK_WDT" | "WDT" | "DEEPSLEEP" | "BROWNOUT" | "SDIO" | "USB" | "JTAG" | "EFUSE" | "PWR_GLITCH" | "CPU_LOCKUP";
  i2sReadErrors?: number;
  ts?: number;
  volumePercent?: number;
  /** Whether the Bluetooth headset of a board that hears and speaks through one alone is linked (repo esp-sr-s31): false, it hears nothing. */
  headsetLinked?: boolean;
  /** Voice packets of the headset's channels since boot (esp_hf_ag_pkt_stat_nums_get, repo esp-sr-s31): received, received whole, received with errors, never received, partly lost; sent, sent and lost. */
  headsetLink?: {
    rxTotal: number;
    rxGood: number;
    rxBad: number;
    rxNone: number;
    rxLost: number;
    txTotal: number;
    txLost: number;
  };
  commandsVersion?: number;
  activitiesVersion?: number;
  /** The voice clips its command set and its activity_set name (KEHOACH 3.22): how many are on the card, of how many. */
  clips?: {
    held: number;
    wanted: number;
  };
  /** The SD card of a board with a slot (KEHOACH 3.19): mounted or not, its size and free space in MiB, entries still to send, entries pruned to free space and card writes failed since boot. */
  sd?: {
    mounted: boolean;
    totalMib?: number;
    freeMib?: number;
    pending?: number;
    pruned?: number;
    writeFailures?: number;
  };
}

export const heartbeatSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  fw: z.string().max(32).regex(new RegExp("^[0-9A-Za-z._+-]{1,32}$", "u")),
  models: z.string().max(32).regex(new RegExp("^[0-9A-Za-z._+-]{1,32}$", "u")).optional(),
  vision: z.string().max(32).regex(new RegExp("^[0-9A-Za-z._+-]{1,32}$", "u")).optional(),
  chip: z.string().max(13).regex(new RegExp("^esp32[a-z0-9]{0,8}$", "u")).optional(),
  board: z.string().max(1).regex(new RegExp("^[A-Z]$", "u")).optional(),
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
  chipTempC: z.number().int().min(-40).max(125).optional(),
  resetReason: z.enum(["UNKNOWN", "POWERON", "EXT", "SW", "PANIC", "INT_WDT", "TASK_WDT", "WDT", "DEEPSLEEP", "BROWNOUT", "SDIO", "USB", "JTAG", "EFUSE", "PWR_GLITCH", "CPU_LOCKUP"]).optional(),
  i2sReadErrors: z.number().int().min(0).max(4294967295).optional(),
  ts: z.number().int().min(0).max(4294967295).optional(),
  volumePercent: z.number().int().min(0).max(100).optional(),
  headsetLinked: z.boolean().optional(),
  headsetLink: z.strictObject({
    rxTotal: z.number().int().min(0).max(4294967295),
    rxGood: z.number().int().min(0).max(4294967295),
    rxBad: z.number().int().min(0).max(4294967295),
    rxNone: z.number().int().min(0).max(4294967295),
    rxLost: z.number().int().min(0).max(4294967295),
    txTotal: z.number().int().min(0).max(4294967295),
    txLost: z.number().int().min(0).max(4294967295),
  }).optional(),
  commandsVersion: z.number().int().min(1).max(2147483647).optional(),
  activitiesVersion: z.number().int().min(1).max(2147483647).optional(),
  clips: z.strictObject({
    held: z.number().int().min(0).max(65535),
    wanted: z.number().int().min(0).max(65535),
  }).optional(),
  sd: z.strictObject({
    mounted: z.boolean(),
    totalMib: z.number().int().min(0).max(4294967295).optional(),
    freeMib: z.number().int().min(0).max(4294967295).optional(),
    pending: z.number().int().min(0).max(4294967295).optional(),
    pruned: z.number().int().min(0).max(4294967295).optional(),
    writeFailures: z.number().int().min(0).max(4294967295).optional(),
  }).optional(),
}) satisfies z.ZodType<HeartbeatPayload>;
