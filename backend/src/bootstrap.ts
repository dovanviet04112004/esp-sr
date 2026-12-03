import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BadRequestException,
  HttpStatus,
  PayloadTooLargeException,
  ValidationPipe,
  type INestApplication,
  type ValidationError,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject, type ResponseObject } from "@nestjs/swagger";
import cookieParser from "cookie-parser";
import type { NextFunction, Request, Response } from "express";
import helmet from "helmet";

import type { ErrorBody } from "./common/dto/error-body.dto.js";
import { AllExceptionsFilter } from "./common/filters/all-exceptions.filter.js";
import type { Env } from "./config/env.schema.js";

export const API_PREFIX = "api";
export const DOCS_PATH = `${API_PREFIX}/docs`;

/** Every tag a controller may carry and what it groups, in Vietnamese like the rest of the reference (KEHOACH 4.10). */
export const API_TAGS: Record<string, string> = {
  health: "Tình trạng của api và các dịch vụ nó cần.",
};

function failedFields(errors: ValidationError[], prefix = ""): string[] {
  return errors.flatMap((error) => {
    const path = `${prefix}${error.property}`;
    const own = Object.keys(error.constraints ?? {}).length > 0 ? [path] : [];
    return [...own, ...failedFields(error.children ?? [], `${path}.`)];
  });
}

function validationFailed(errors: ValidationError[]): BadRequestException {
  return new BadRequestException({ message: "VALIDATION_FAILED", fields: [...new Set(failedFields(errors))] });
}

// A body parser refuses ahead of every route, in prose that Nest passes on; its client errors get codes here.
function bodyFault(error: unknown, _req: Request, _res: Response, next: NextFunction): void {
  const fault = error as { type?: unknown; status?: unknown } | null;
  if (typeof fault?.type !== "string" || typeof fault.status !== "number" || fault.status >= 500) {
    return next(error);
  }
  if (fault.status === HttpStatus.PAYLOAD_TOO_LARGE) {
    return next(new PayloadTooLargeException("BODY_TOO_LARGE"));
  }
  next(new BadRequestException("BODY_INVALID"));
}

// The test build sits one directory deeper than dist/, so the manifest is searched for upward.
function packageVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, "package.json")) && dirname(dir) !== dir) {
    dir = dirname(dir);
  }
  const file = join(dir, "package.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version : "0.0.0";
}

// Opens each operation's text with who may call it, and puts the operation's own path into its error examples.
function annotated(document: OpenAPIObject): OpenAPIObject {
  for (const [path, item] of Object.entries(document.paths)) {
    for (const operation of [item.get, item.post, item.put, item.patch, item.delete]) {
      if (!operation) {
        continue;
      }
      const callers = operation.security?.length ? "Cần đăng nhập." : "Công khai: không cần đăng nhập.";
      operation.description = operation.description ? `**${callers}**\n\n${operation.description}` : `**${callers}**`;
      for (const [status, answer] of Object.entries(operation.responses)) {
        const example = (answer as ResponseObject).content?.["application/json"]?.example as ErrorBody | undefined;
        if (Number(status) >= 400 && example) {
          example.path = path.replace(/\{[^}]+\}/g, "1");
        }
      }
    }
  }
  return document;
}

function apiDocument(app: INestApplication): OpenAPIObject {
  const built = new DocumentBuilder()
    .setTitle("API hệ web esp-sr")
    .setDescription(
      "Quản trị board, thu mẫu giọng, dữ liệu, huấn luyện, phát hành OTA và luật nhắc (KẾ HOẠCH §10). Mọi lỗi trả về " +
        "đúng một khuôn ErrorBody, trong đó message là mã UPPER_SNAKE để web đổi thành câu; api không gửi câu chữ. Đầu " +
        "mô tả của mỗi thao tác ghi ai được gọi.",
    )
    .setVersion(packageVersion())
    .build();
  built.tags = Object.entries(API_TAGS).map(([name, description]) => ({ name, description }));
  return annotated(SwaggerModule.createDocument(app, built));
}

/** Everything the running api has, for main.ts and the e2e suites alike, so a test never runs a different app. */
export function configure(app: NestExpressApplication): void {
  const config = app.get(ConfigService<Env, true>);
  app.setGlobalPrefix(API_PREFIX);
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({ origin: config.get("CORS_ORIGIN", { infer: true }), credentials: true });
  // Parsers registered here make Nest skip its own, so bodyFault sits right behind them.
  app.useBodyParser("json");
  app.useBodyParser("urlencoded", { extended: true });
  app.use(bodyFault);
  // An undeclared field is a rejection, not something to ignore.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationFailed,
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();
  SwaggerModule.setup(DOCS_PATH, app, () => apiDocument(app), {
    jsonDocumentUrl: `${DOCS_PATH}/json`,
    yamlDocumentUrl: `${DOCS_PATH}/yaml`,
  });
}
