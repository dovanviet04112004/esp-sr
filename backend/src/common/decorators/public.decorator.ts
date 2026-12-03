import { SetMetadata } from "@nestjs/common";

export const PUBLIC_KEY = "public";

/** Open a route to callers with no token; every other route asks for one (KEHOACH 10.14). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC_KEY, true);
