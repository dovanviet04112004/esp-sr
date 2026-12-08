import { SetMetadata } from "@nestjs/common";

export const HEAVY_KEY = "heavy";

/** Mark a route whose one call costs many queries: each account may call it RATE_HEAVY_PER_MINUTE times a minute,
 *  counted apart from its other requests (KEHOACH 10.14). */
export const Heavy = (): MethodDecorator => SetMetadata(HEAVY_KEY, true);
