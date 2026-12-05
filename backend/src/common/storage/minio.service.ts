import { createHash } from "node:crypto";
import { Transform, type Readable } from "node:stream";

import { HttpException, Injectable, PayloadTooLargeException, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Client } from "minio";

import type { Env } from "../../config/env.schema.js";

const HTTPS = "https:";

/** A request body on its way to MinIO, counted and hashed as it passes. */
export interface Metered {
  body: Transform;
  sizeBytes(): number;
  sha256(): string;
  /** Stop reading the source after a refusal, draining what is still coming so the answer reaches the sender. */
  release(): void;
}

/** Pass source through, counting and hashing it, and fail with BODY_TOO_LARGE past maxBytes (KEHOACH 10.9). */
export function metered(source: Readable, maxBytes: number): Metered {
  const hash = createHash("sha256");
  let sizeBytes = 0;
  const body = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      sizeBytes += chunk.byteLength;
      if (sizeBytes > maxBytes) {
        done(new PayloadTooLargeException("BODY_TOO_LARGE"));
        return;
      }
      hash.update(chunk);
      done(null, chunk);
    },
  });
  source.on("error", (error) => body.destroy(error));
  source.pipe(body);
  return {
    body,
    sizeBytes: () => sizeBytes,
    sha256: () => hash.copy().digest("hex"),
    release: () => {
      source.unpipe(body);
      source.resume();
    },
  };
}

/** The api's one door to MinIO (KEHOACH 10.2); without MINIO_URL every read answers DEPENDENCY_DOWN. */
@Injectable()
export class MinioService {
  private readonly client: Client | null;

  constructor(config: ConfigService<Env, true>) {
    const url = config.get("MINIO_URL", { infer: true });
    if (!url) {
      this.client = null;
      return;
    }
    const at = new URL(url);
    this.client = new Client({
      endPoint: at.hostname,
      port: Number(at.port) || undefined,
      useSSL: at.protocol === HTTPS,
      accessKey: config.get("MINIO_ACCESS_KEY", { infer: true }) ?? "",
      secretKey: config.get("MINIO_SECRET_KEY", { infer: true }) ?? "",
    });
  }

  /** The whole text of one object, or null when it is not there. */
  async text(bucket: string, key: string): Promise<string | null> {
    const client = this.ready();
    try {
      const stream = await client.getObject(bucket, key);
      const parts: Buffer[] = [];
      for await (const part of stream) {
        parts.push(part as Buffer);
      }
      return Buffer.concat(parts).toString("utf8");
    } catch (error) {
      if ((error as { code?: string }).code === "NoSuchKey") {
        return null;
      }
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
  }

  async put(bucket: string, key: string, body: string): Promise<void> {
    await this.ready().putObject(bucket, key, Buffer.from(body, "utf8"));
  }

  /** Keep a file as its bytes; a store that does not take it answers DEPENDENCY_DOWN. */
  async store(bucket: string, key: string, bytes: Buffer): Promise<void> {
    const client = this.ready();
    try {
      await client.putObject(bucket, key, bytes, bytes.length);
    } catch {
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
  }

  /** Keep a stream as an object without holding it in memory; a refusal the stream raises passes through as it is. */
  async storeStream(bucket: string, key: string, body: Readable, sizeBytes?: number): Promise<void> {
    const client = this.ready();
    try {
      await client.putObject(bucket, key, body, sizeBytes);
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
  }

  /** The size of one object in bytes, or null when it is not there. */
  async sizeOf(bucket: string, key: string): Promise<number | null> {
    const client = this.ready();
    try {
      return (await client.statObject(bucket, key)).size;
    } catch (error) {
      if ((error as { code?: string }).code === "NotFound" || (error as { code?: string }).code === "NoSuchKey") {
        return null;
      }
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
  }

  /** A stream of one object, or of `length` bytes from `offset`; null when it is not there. */
  async read(bucket: string, key: string, offset = 0, length?: number): Promise<Readable | null> {
    const client = this.ready();
    try {
      return offset === 0 && length === undefined ? await client.getObject(bucket, key) : await client.getPartialObject(bucket, key, offset, length);
    } catch (error) {
      if ((error as { code?: string }).code === "NoSuchKey") {
        return null;
      }
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
  }

  async remove(bucket: string, keys: string[]): Promise<void> {
    await this.ready().removeObjects(bucket, keys);
  }

  /** Remove every object whose key opens with prefix, as a speaker's erasure needs (KEHOACH 1.4); answers how many. */
  async removePrefix(bucket: string, prefix: string): Promise<number> {
    const client = this.ready();
    const keys: string[] = [];
    for await (const one of client.listObjectsV2(bucket, prefix, true) as AsyncIterable<{ name?: string }>) {
      if (one.name) {
        keys.push(one.name);
      }
    }
    if (keys.length > 0) {
      await client.removeObjects(bucket, keys);
    }
    return keys.length;
  }

  private ready(): Client {
    if (!this.client) {
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
    return this.client;
  }
}
