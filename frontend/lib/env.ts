import { z } from "zod";

// zod probes eval once, which the page's nonce policy reports as a violation; jitless skips the probe (KEHOACH 10.14).
z.config({ jitless: true });

const schema = z.object({
  // Same origin behind Traefik (KEHOACH 10.2); a dev server outside compose points it at the api.
  NEXT_PUBLIC_API_URL: z
    .string()
    .optional()
    .transform((held) => held || "/api"),
  NEXT_PUBLIC_APP_TIMEZONE: z
    .string()
    .optional()
    .transform((held) => held || "Asia/Ho_Chi_Minh")
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }, "NEXT_PUBLIC_APP_TIMEZONE must be an IANA zone name"),
});

type Env = z.infer<typeof schema>;

export const isProduction = process.env.NODE_ENV === "production";

/** The only `process.env` read in the frontend; Next inlines NEXT_PUBLIC_ names at build time, so each is named in full. */
export const env: Env = schema.parse({
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
  NEXT_PUBLIC_APP_TIMEZONE: process.env.NEXT_PUBLIC_APP_TIMEZONE,
});
