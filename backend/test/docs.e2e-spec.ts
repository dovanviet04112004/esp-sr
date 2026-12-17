import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configure, DOCS_PATH } from "../src/bootstrap.js";
import { validateEnv } from "../src/config/env.schema.js";

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const ERROR_REF = "#/components/schemas/ErrorBody";
const CODE = /^[A-Z0-9_]+$/;
// Every operation opens by saying who may call it (KEHOACH 4.10).
const CALLERS = /^\*\*(Công khai|Trình duyệt mang cookie|Vai: |Mọi vai đã đăng nhập|Máy giữ vé phát hành|Container đọc giọng giữ)/;
const VIETNAMESE = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/iu;

interface Answer {
  description?: string;
  content?: Record<string, { schema?: { $ref?: string }; example?: { statusCode?: number; message?: string; path?: string } }>;
}

interface Operation {
  summary?: string;
  description?: string;
  security?: Record<string, string[]>[];
  tags?: string[];
  responses?: Record<string, Answer>;
}

interface ApiDoc {
  info: { title?: string; description?: string };
  tags?: { name: string; description?: string }[];
  paths: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>>;
  components?: { schemas?: Record<string, { properties?: Record<string, { description?: string }> }> };
}

/** What breaks the reference rules of KEHOACH 4.10, one line per fault; empty when the reference holds. */
function faults(doc: ApiDoc): string[] {
  const found: string[] = [];
  const vietnamese = (where: string, text: string | undefined) => {
    if (!text || !VIETNAMESE.test(text)) {
      found.push(`${where}: not Vietnamese`);
    }
  };
  vietnamese("info.title", doc.info.title);
  vietnamese("info.description", doc.info.description);
  const tags = new Map((doc.tags ?? []).map((tag) => [tag.name, tag.description]));
  for (const [name, description] of tags) {
    vietnamese(`tag ${name}`, description);
  }
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) {
        continue;
      }
      const at = `${method.toUpperCase()} ${path}`;
      vietnamese(`${at} summary`, operation.summary);
      if (!CALLERS.test(operation.description ?? "")) {
        found.push(`${at}: no callers line`);
      }
      if (!operation.tags?.length || !operation.tags.every((tag) => tags.has(tag))) {
        found.push(`${at}: tag missing or not declared`);
      }
      const answers = Object.entries(operation.responses ?? {});
      // 204 says there is no body, so it needs no type.
      if (!answers.some(([status, answer]) => status === "204" || (status.startsWith("2") && answer.content))) {
        found.push(`${at}: no typed success answer`);
      }
      for (const [status, answer] of answers) {
        vietnamese(`${at} ${status}`, answer.description);
        if (Number(status) < 400) {
          continue;
        }
        const media = answer.content?.["application/json"];
        if (media?.schema?.$ref !== ERROR_REF) {
          found.push(`${at} ${status}: not ErrorBody`);
        }
        const example = media?.example;
        const concrete = path.replace(/\{[^}]+\}/g, "1");
        if (example?.statusCode !== Number(status) || !CODE.test(example.message ?? "") || example.path !== concrete) {
          found.push(`${at} ${status}: example does not match`);
        }
      }
    }
  }
  for (const [name, schema] of Object.entries(doc.components?.schemas ?? {})) {
    for (const [field, property] of Object.entries(schema.properties ?? {})) {
      vietnamese(`${name}.${field}`, property.description);
    }
  }
  return found;
}

describe("api reference (e2e)", () => {
  let app: NestExpressApplication;
  let doc: ApiDoc;

  before(async () => {
    void validateEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configure(app);
    await app.init();
    doc = (await request(app.getHttpServer()).get(`/${DOCS_PATH}/json`).expect(200)).body as ApiDoc;
  });

  after(async () => {
    await app.close();
  });

  it("serves the reference page with assets a plain-HTTP browser loads as they are", async () => {
    const res = await request(app.getHttpServer()).get(`/${DOCS_PATH}`);
    assert.equal(res.status, 200);
    assert.match(res.text, /swagger-ui/);
    const policy = String(res.headers["content-security-policy"]);
    assert.match(policy, /default-src 'self'/, "the policy itself stays");
    assert.doesNotMatch(policy, /upgrade-insecure-requests/, "without TLS, an upgrade turns every asset into a failed https fetch");
  });

  it("documents every operation in Vietnamese, with a declared tag, a typed answer and ErrorBody errors", () => {
    assert.ok(Object.keys(doc.paths).includes("/api/health"));
    assert.deepEqual(faults(doc), []);
  });

  it("says who may call each operation, read off the guards", () => {
    assert.match(doc.paths["/api/health"]?.get?.description ?? "", /^\*\*Công khai: không cần đăng nhập\.\*\*/);
    assert.match(doc.paths["/api/users"]?.get?.description ?? "", /^\*\*Vai: ADMIN\.\*\*/);
    assert.match(doc.paths["/api/auth/me"]?.get?.description ?? "", /^\*\*Mọi vai đã đăng nhập\.\*\*/);
    assert.match(doc.paths["/api/auth/refresh"]?.post?.description ?? "", /^\*\*Trình duyệt mang cookie làm mới\.\*\*/);
    assert.deepEqual(doc.paths["/api/users"]?.get?.security, [{ bearer: [] }]);
    assert.deepEqual(doc.paths["/api/health"]?.get?.security, []);
    assert.match(doc.paths["/api/releases"]?.post?.description ?? "", /^\*\*Máy giữ vé phát hành của RELEASE_PUBLISHERS/);
    assert.deepEqual(doc.paths["/api/releases"]?.post?.security, [{ publisher: [] }], "a machine's token, never a session");
    assert.deepEqual(doc.paths["/api/releases"]?.get?.security, [{ bearer: [] }]);
    assert.match(doc.paths["/api/voices/claim"]?.post?.description ?? "", /^\*\*Container đọc giọng giữ VOICE_WORKER_TOKEN/);
    assert.deepEqual(doc.paths["/api/voices/claim"]?.post?.security, [{ voiceWorker: [] }]);
  });

  it("lists the rate guard's answer on every signed-in operation and names the heavy ones", () => {
    const limited = (path: string) => doc.paths[path]?.get?.responses?.["429"]?.content?.["application/json"]?.example?.message;
    assert.equal(limited("/api/auth/me"), "RATE_LIMITED");
    assert.equal(limited("/api/health"), undefined, "a caller without a token is Traefik's to limit");
    assert.match(doc.paths["/api/search"]?.get?.description ?? "", /Route nặng/);
    assert.doesNotMatch(doc.paths["/api/auth/me"]?.get?.description ?? "", /Route nặng/);
  });

  it("catches a reference that breaks each rule", () => {
    const broken = structuredClone(doc);
    const health = broken.paths["/api/health"]?.get;
    const unavailable = health?.responses?.["503"]?.content?.["application/json"];
    assert.ok(health && unavailable?.schema && unavailable.example);
    delete health.summary;
    health.description = "Healthcheck, no callers line";
    health.tags = ["undeclared"];
    unavailable.schema.$ref = "#/components/schemas/HealthView";
    unavailable.example.statusCode = 400;
    const message = broken.components?.schemas?.ErrorBody?.properties?.message;
    assert.ok(message);
    message.description = "UPPER_SNAKE code, never a sentence";
    assert.deepEqual(faults(broken).sort(), [
      "ErrorBody.message: not Vietnamese",
      "GET /api/health 503: example does not match",
      "GET /api/health 503: not ErrorBody",
      "GET /api/health summary: not Vietnamese",
      "GET /api/health: no callers line",
      "GET /api/health: tag missing or not declared",
    ]);
  });

  it("answers an unknown route with ROUTE_NOT_FOUND in the ErrorBody shape", async () => {
    const res = await request(app.getHttpServer()).get("/api/no-such-route");
    assert.equal(res.status, 404);
    assert.equal(res.body.message, "ROUTE_NOT_FOUND");
    assert.equal(res.body.path, "/api/no-such-route");
    assert.ok(!Number.isNaN(Date.parse(res.body.ts)));
  });

  it("answers a body that is not JSON with BODY_INVALID, not a parser's prose", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/health")
      .set("Content-Type", "application/json")
      .send("{ not json");
    assert.equal(res.status, 400);
    assert.equal(res.body.message, "BODY_INVALID");
  });

  it("answers a body past the parser's limit with BODY_TOO_LARGE", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/health")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ filler: "x".repeat(200_000) }));
    assert.equal(res.status, 413);
    assert.equal(res.body.message, "BODY_TOO_LARGE");
  });
});
