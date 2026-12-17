import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BadRequestException,
  HttpStatus,
  NotFoundException,
  PayloadTooLargeException,
  ValidationPipe,
  type INestApplication,
  type ValidationError,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ModulesContainer } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject, type ResponseObject } from "@nestjs/swagger";
import cookieParser from "cookie-parser";
import type { NextFunction, Request, Response } from "express";
import helmet from "helmet";

import { API_AUTH, errorDoc } from "./common/decorators/api-docs.decorator.js";
import { HEAVY_KEY } from "./common/decorators/heavy.decorator.js";
import { PUBLIC_KEY } from "./common/decorators/public.decorator.js";
import { PUBLISHER_KEY } from "./common/decorators/publisher.decorator.js";
import { ROLES_KEY } from "./common/decorators/roles.decorator.js";
import { SCOPED_KEY } from "./common/decorators/scoped.decorator.js";
import type { ErrorBody } from "./common/dto/error-body.dto.js";
import { AllExceptionsFilter } from "./common/filters/all-exceptions.filter.js";
import type { Env } from "./config/env.schema.js";
import { AuthService } from "./modules/auth/auth.service.js";
import { FeedAdapter } from "./modules/realtime/realtime.gateway.js";
import { VOICE_WORKER_KEY } from "./modules/voices/voice-worker.guard.js";
import { DOCS_COOKIE, DOCS_SESSION_TTL_S, REFRESH_COOKIE } from "./modules/auth/auth.types.js";

export const API_PREFIX = "api";
const ERROR_BODY_REF = "#/components/schemas/ErrorBody";
export const DOCS_PATH = `${API_PREFIX}/docs`;

/** Every tag a controller may carry and what it groups, in Vietnamese like the rest of the reference (KEHOACH 4.10). */
export const API_TAGS: Record<string, string> = {
  auth: "Đăng nhập, phiên, mật khẩu của chính mình, và vé mở tài liệu này.",
  users: "Tài khoản và vai; chỉ ADMIN.",
  devices: "Sổ thiết bị: board đã nhận, board chờ nhận, tin mới nhất và sự kiện của từng board.",
  captures: "Ảnh và nhật ký của board C: lần chụp, khung nhận diện, lời ghi chú, số đo cảm biến lúc chụp, ảnh qua đường ký có hạn.",
  commands: "Bộ lệnh board hiểu: tạo, sửa theo luật trùng mã, trùng câu, và gửi xuống board qua down/commands.",
  activities:
    "Loại việc của nhật ký: câu gọi, các hành động (chụp ảnh, ghi chú) và vật phải thấy, câu board đọc; gửi xuống board qua down/activities, " +
    "bắt đầu một việc từ web (KẾ HOẠCH §3.22, §10.17).",
  journal: "Nhật ký theo việc: mỗi lượt làm việc với các lần chụp của nó, và gắn lần chụp lẻ vào một loại việc (KẾ HOẠCH §10.17).",
  voices: "Giọng của board: việc cho container đọc giọng, nhận và nghe lại từng câu, nghe thử qua đường ký (KẾ HOẠCH §10.17).",
  speakers:
    "Người nói: sổ người đọc mẫu với mã spk_NNN và phiếu đồng ý, xoá giọng theo yêu cầu; và danh sách người nói của một board " +
    "xuống qua down/speakers, bật tắt kiểm giọng (KẾ HOẠCH §1.4, §3.17).",
  phrases: "Câu cần dạy: câu đánh thức và câu lệnh người nói được nhắc đọc trong phiên thu; nhập từ một bộ lệnh.",
  recording: "Phiên thu: người nói có phiếu, các câu và kiểu đọc, tải mẫu WAV từ micro của trình duyệt (KẾ HOẠCH §10.7).",
  samples: "Mẫu đã thu: kiểm bằng ASR và CER so với câu mẫu, nghe qua đường ký có hạn, duyệt mẫu chờ (KẾ HOẠCH §10.8).",
  notifications:
    "Thông báo của chính người gọi: loại có sẵn hệ tự sinh theo vai và theo board người ấy giữ, chuông và trang Thông báo, việc cần " +
    "làm, đánh dấu đọc, cất, Xong, và mỗi người bật tắt từng loại (KẾ HOẠCH §10.11).",
  datasets:
    "Dataset: đóng băng mẫu đã nhận thành một phiên bản chia theo người nói, manifest ở bucket datasets, dựng trên worker xuống " +
    "raw/app/ (KẾ HOẠCH §10.9); chỉ ADMIN và ENGINEER.",
  imports:
    "Nhập kho: kho tải về ở nơi khác, ghi nguồn và giấy phép, zip vào bucket imports theo dòng hay thư mục có sẵn trên máy chủ, " +
    "job import-screen sàng lọc từng mẩu theo luật của loại (KẾ HOẠCH §10.9); chỉ ADMIN và ENGINEER.",
  packages:
    "Gói detect: nơi học giao model.pt và data/ trong một tệp zip, api cất vào MinIO theo dòng và kiểm mục lục, worker giải xuống " +
    "interim/detect/ trước detect-import (KẾ HOẠCH §10.9); chỉ ADMIN và ENGINEER.",
  claims: "Nhận máy: link dùng một lần board xin qua up/claim hay quản trị tạo, để người dùng cuối nhận board về tài khoản.",
  audit: "Nhật ký ai đã làm gì; chỉ ADMIN đọc.",
  jobs: "Job cho worker: lệnh make của danh mục, chạy trên máy còn sống, nhật ký, huỷ; chỉ ADMIN và ENGINEER.",
  chains: "Chuỗi học: các lệnh make của một nhánh chạy lần lượt trên một máy, giá trị chờ, chạy lại từ bước hỏng; chỉ ADMIN và ENGINEER.",
  releases:
    "Bản phát hành: máy gửi ảnh firmware và ảnh model bằng vé của nó, api kiểm chip, phiên bản và mã băm từ chính tệp; " +
    "ADMIN và ENGINEER xem danh sách và từng bản.",
  rollouts:
    "Rollout OTA: mời một bản tới board cùng chip và board qua down/ota mang link tải ký có hạn, theo dõi từng board qua up/status; " +
    "người dùng là ADMIN và ENGINEER, riêng link tải mở cho app cứu hộ của board.",
  search: "Ô tìm kiếm của thanh trên: board, bộ lệnh, tài khoản, job, lượt huấn luyện, ảnh trong phạm vi của người gọi, mỗi loại tối đa năm.",
  system: "Trang Sức khoẻ của mục Hệ thống: dịch vụ api cần, máy chạy job, hàng đợi job, ổ đĩa và board; chỉ ADMIN, chỉ đọc.",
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

interface Access {
  open: boolean;
  publisher: boolean;
  voiceWorker: boolean;
  roles?: string[];
  scoped: boolean;
  heavy: boolean;
}

// What the global guards will ask of each handler, keyed by the operationId Swagger derives: Class_method.
function accessByOperation(app: INestApplication): Map<string, Access> {
  const found = new Map<string, Access>();
  const read = <T>(key: string, method: object, cls: object): T | undefined =>
    (Reflect.getMetadata(key, method) ?? Reflect.getMetadata(key, cls)) as T | undefined;
  for (const moduleRef of app.get(ModulesContainer).values()) {
    for (const { metatype } of moduleRef.controllers.values()) {
      const cls = metatype as unknown as { name: string; prototype: Record<string, object> };
      for (const name of Object.getOwnPropertyNames(cls.prototype).filter((key) => key !== "constructor")) {
        const method = cls.prototype[name] as object;
        found.set(`${cls.name}_${name}`, {
          open: read<boolean>(PUBLIC_KEY, method, cls) === true,
          publisher: read<boolean>(PUBLISHER_KEY, method, cls) === true,
          voiceWorker: read<boolean>(VOICE_WORKER_KEY, method, cls) === true,
          roles: read<string[]>(ROLES_KEY, method, cls),
          scoped: read<object>(SCOPED_KEY, method, cls) !== undefined,
          heavy: Reflect.getMetadata(HEAVY_KEY, method) === true,
        });
      }
    }
  }
  return found;
}

function callersOf(access: Access | undefined, cookie: boolean): string {
  if (access?.publisher) {
    return "Máy giữ vé phát hành của RELEASE_PUBLISHERS; phiên đăng nhập của người không mở được.";
  }
  if (access?.voiceWorker) {
    return "Container đọc giọng giữ VOICE_WORKER_TOKEN; phiên đăng nhập của người không mở được.";
  }
  if (access?.open) {
    return cookie ? "Trình duyệt mang cookie làm mới." : "Công khai: không cần đăng nhập.";
  }
  const who = access?.roles?.length ? `Vai: ${access.roles.join(", ")}.` : "Mọi vai đã đăng nhập.";
  const scoped = access?.scoped ? `${who} USER chỉ với board của mình.` : who;
  return access?.heavy ? `${scoped} Route nặng: số lần gọi mỗi phút có hạn riêng.` : scoped;
}

// Security and the callers line come from the guards' own metadata, so the reference cannot drift from them.
function annotated(document: OpenAPIObject, access: Map<string, Access>): OpenAPIObject {
  for (const [path, item] of Object.entries(document.paths)) {
    for (const operation of [item.get, item.post, item.put, item.patch, item.delete]) {
      if (!operation) {
        continue;
      }
      const held = access.get(operation.operationId ?? "");
      const cookie = path.endsWith("/auth/refresh");
      operation.security = held?.publisher
        ? [{ [API_AUTH.publisher]: [] }]
        : held?.voiceWorker
          ? [{ [API_AUTH.voiceWorker]: [] }]
          : held?.open
            ? cookie
              ? [{ [API_AUTH.refresh]: [] }]
              : []
            : [{ [API_AUTH.user]: [] }];
      const callers = callersOf(held, cookie);
      operation.description = operation.description ? `**${callers}**\n\n${operation.description}` : `**${callers}**`;
      // RateGuard answers every signed-in operation, so the reference says so without each controller repeating it.
      if (!held?.open && !held?.publisher && !operation.responses[HttpStatus.TOO_MANY_REQUESTS]) {
        const { description, example } = errorDoc(HttpStatus.TOO_MANY_REQUESTS);
        operation.responses[HttpStatus.TOO_MANY_REQUESTS] = {
          description,
          content: { "application/json": { schema: { $ref: ERROR_BODY_REF }, example } },
        };
      }
      for (const [status, held] of Object.entries(operation.responses)) {
        const answer = held as ResponseObject;
        const media = answer.content?.["application/json"];
        const example = media?.example as ErrorBody | undefined;
        // A controller's ApiErrors hands every operation the same response object, so each gets its own copy.
        if (Number(status) >= 400 && media && example) {
          const own = { ...example, path: path.replace(/\{[^}]+\}/g, "1") };
          operation.responses[status] = { ...answer, content: { "application/json": { ...media, example: own } } };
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
        "mô tả của mỗi thao tác ghi ai được gọi. Đăng nhập ở POST /api/auth/login rồi gửi access token trong header " +
        "Authorization: Bearer.",
    )
    .setVersion(packageVersion())
    .addBearerAuth({ type: "http", description: "Access token từ POST /api/auth/login hay /api/auth/refresh" }, API_AUTH.user)
    .addBearerAuth({ type: "http", description: "Vé của một máy phát hành: WORKER_API_TOKEN của máy ấy (KẾ HOẠCH §10.10)" }, API_AUTH.publisher)
    .addBearerAuth({ type: "http", description: "VOICE_WORKER_TOKEN của container đọc giọng (KẾ HOẠCH §10.17)" }, API_AUTH.voiceWorker)
    .addCookieAuth(
      REFRESH_COOKIE,
      { type: "apiKey", description: "Cookie làm mới httpOnly, chỉ POST /api/auth/refresh đọc" },
      API_AUTH.refresh,
    )
    .build();
  built.tags = Object.entries(API_TAGS).map(([name, description]) => ({ name, description }));
  return annotated(SwaggerModule.createDocument(app, built), accessByOperation(app));
}

// Anything short of a standing reference session answers as a route that does not exist (KEHOACH 4.10).
function docsGate(auth: AuthService, secure: boolean) {
  const hidden = (next: NextFunction) => next(new NotFoundException("ROUTE_NOT_FOUND"));
  return (req: Request, res: Response, next: NextFunction): void => {
    const pass = typeof req.query.pass === "string" ? req.query.pass : null;
    if (pass !== null) {
      void auth.openDocs(pass).then((session) => {
        if (session === null) {
          return hidden(next);
        }
        const cookie = { httpOnly: true, secure, sameSite: "strict" as const, path: `/${DOCS_PATH}` };
        res.cookie(DOCS_COOKIE, session, { ...cookie, maxAge: DOCS_SESSION_TTL_S * 1000 });
        res.redirect(303, `/${DOCS_PATH}`);
      }, () => hidden(next));
      return;
    }
    const session = (req.cookies as Record<string, string | undefined>)[DOCS_COOKIE];
    if (!session) {
      return hidden(next);
    }
    void auth.docsSessionStands(session).then((stands) => (stands ? next() : hidden(next)), () => hidden(next));
  };
}

/** Everything the running api has, for main.ts and the e2e suites alike, so a test never runs a different app. */
export function configure(app: NestExpressApplication): void {
  const config = app.get(ConfigService<Env, true>);
  app.setGlobalPrefix(API_PREFIX);
  const hops = config.get("TRUST_PROXY_HOPS", { infer: true });
  if (hops > 0) {
    app.set("trust proxy", hops);
  }
  // Over plain HTTP the browser would fetch the API reference's scripts as https and draw a blank page (KEHOACH 10.14).
  const secure = config.get("COOKIE_SECURE", { infer: true });
  app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: secure ? [] : null } } }));
  app.use(cookieParser());
  const origins = config.get("CORS_ORIGIN", { infer: true }).split(",");
  app.enableCors({ origin: origins, credentials: true });
  app.useWebSocketAdapter(new FeedAdapter(app, origins));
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
  const docs = config.get("API_DOCS", { infer: true });
  if (docs === "admin") {
    app.use(`/${DOCS_PATH}`, docsGate(app.get(AuthService), config.get("COOKIE_SECURE", { infer: true })));
  }
  if (docs !== "off") {
    SwaggerModule.setup(DOCS_PATH, app, () => apiDocument(app), {
      jsonDocumentUrl: `${DOCS_PATH}/json`,
      yamlDocumentUrl: `${DOCS_PATH}/yaml`,
      // A reference opened on live data only reads; trying calls belongs to a developer's own stack.
      swaggerOptions: docs === "admin" ? { supportedSubmitMethods: [] } : {},
    });
  }
}
