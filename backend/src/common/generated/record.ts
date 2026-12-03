// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/record.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

import { type CapturePayload, captureSchema } from "./capture.js";
import { type DetectionsPayload, detectionsSchema } from "./detections.js";
import { type SensorsPayload, sensorsSchema } from "./sensors.js";

/** The record of one capture, live on up/record or late from the card's .JSN: the capture, what detect found, the latest sensor reading. */
export interface RecordPayload {
  capture: CapturePayload;
  detections?: DetectionsPayload;
  sensors?: SensorsPayload;
}

export const recordSchema = z.strictObject({
  capture: captureSchema,
  detections: detectionsSchema.optional(),
  sensors: sensorsSchema.optional(),
}) satisfies z.ZodType<RecordPayload>;
