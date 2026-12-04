// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/claim_offer.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The server's answer to claim_ask: a one-use link and how long it stands, or OWNED when the board already has an owner (KEHOACH 10.6). */
export interface ClaimOfferPayload {
  state: "OFFERED" | "OWNED";
  url?: string;
  expiresInS?: number;
}

export const claimOfferSchema = z.strictObject({
  state: z.enum(["OFFERED", "OWNED"]),
  url: z.string().min(1).max(255).optional(),
  expiresInS: z.number().int().min(1).max(604800).optional(),
})
  .superRefine((value, ctx) => {
    if (value.state === "OFFERED") {
      for (const name of ["url", "expiresInS"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when state is OFFERED` });
        }
      }
    }
  }) satisfies z.ZodType<ClaimOfferPayload>;
