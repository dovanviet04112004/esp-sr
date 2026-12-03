import { ValidationPipe, type INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import cookieParser from "cookie-parser";
import helmet from "helmet";

import type { Env } from "./config/env.schema.js";

export const API_PREFIX = "api";
const DOCS_PATH = `${API_PREFIX}/docs`;

/** Everything the running api has, for main.ts and the e2e suites alike, so a test never runs a different app. */
export function configure(app: INestApplication): void {
  const config = app.get(ConfigService<Env, true>);
  app.setGlobalPrefix(API_PREFIX);
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({ origin: config.get("CORS_ORIGIN", { infer: true }), credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle("esp-sr api").setVersion("0.1.0").build(),
  );
  SwaggerModule.setup(DOCS_PATH, app, document);
}
