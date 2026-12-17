// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/record.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

import { type CapturePayload, captureSchema } from "./capture.js";
import { type DetectionsPayload, detectionsSchema } from "./detections.js";
import { type EntryPayload, entrySchema } from "./entry.js";
import { type QualityPayload, qualitySchema } from "./quality.js";
import { type SensorsPayload, sensorsSchema } from "./sensors.js";

/** The record of one capture, live on up/record or late from the card's .JSN: the capture, what detect found, the check of the picture, the latest sensor reading, and the guided journal entry it belongs to, if any. */
export interface RecordPayload {
  capture: CapturePayload;
  detections?: DetectionsPayload;
  quality?: QualityPayload;
  sensors?: SensorsPayload;
  entry?: EntryPayload;
}

export const recordSchema = z.strictObject({
  capture: captureSchema,
  detections: detectionsSchema.optional(),
  quality: qualitySchema.optional(),
  sensors: sensorsSchema.optional(),
  entry: entrySchema.optional(),
}) satisfies z.ZodType<RecordPayload>;
