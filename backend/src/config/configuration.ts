import { ConfigModule } from "@nestjs/config";

import { validateEnv } from "./env.schema.js";

/** ConfigModule wired to fail at boot when the environment is incomplete. */
export const configModule = ConfigModule.forRoot({
  isGlobal: true,
  cache: true,
  // The process environment is the one source: compose and the make goals load backend/.env, and a goal may unset a key.
  ignoreEnvFile: true,
  validate: validateEnv,
});
