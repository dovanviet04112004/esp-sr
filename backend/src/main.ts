import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";

import { AppModule } from "./app.module.js";
import { configure } from "./bootstrap.js";
import type { Env } from "./config/env.schema.js";

const MS_PER_S = 1000;

async function start(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configure(app);
  const config = app.get(ConfigService<Env, true>);
  const server = await app.listen(config.get("PORT", { infer: true }));
  server.requestTimeout = config.get("REQUEST_TIMEOUT_S", { infer: true }) * MS_PER_S;
}

void start();
