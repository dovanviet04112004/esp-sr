// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/telemetry.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Front-end figures sampled every 100 ms and sent in batches of telemetry_samples. */
export interface TelemetryPayload {
  deviceId: string;
  seq: number;
  state: "LISTEN" | "COMMAND" | "REPLY";
  samples: {
    doaDeg: number;
    doaConf: number;
    vad: boolean;
    levelDbfs: number;
    gainDb: number;
  }[];
}

export const telemetrySchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  seq: z.number().int().min(0).max(4294967295),
  state: z.enum(["LISTEN", "COMMAND", "REPLY"]),
  samples: z.array(z.strictObject({
    doaDeg: z.number().int().min(-1).max(180),
    doaConf: z.number().int().min(0).max(255),
    vad: z.boolean(),
    levelDbfs: z.number().int().min(-128).max(0),
    gainDb: z.number().int().min(-40).max(40),
  })).min(1).max(10),
}) satisfies z.ZodType<TelemetryPayload>;
