// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/ota_manifest.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Where to fetch a firmware or model image and how to check it. */
export interface OtaManifestPayload {
  kind: "FIRMWARE" | "MODELS" | "VISION";
  version: string;
  url: string;
  sha256: string;
  sizeBytes: number;
}

export const otaManifestSchema = z.strictObject({
  kind: z.enum(["FIRMWARE", "MODELS", "VISION"]),
  version: z.string().max(32).regex(new RegExp("^[0-9A-Za-z._+-]{1,32}$", "u")),
  url: z.string().max(256).regex(new RegExp("^https?://[!-~]{1,248}$", "u")),
  sha256: z.string().max(64).regex(new RegExp("^[0-9a-f]{64}$", "u")),
  sizeBytes: z.number().int().min(1).max(4294967295),
}) satisfies z.ZodType<OtaManifestPayload>;
