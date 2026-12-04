import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";

import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma, type Release, type ReleaseKind } from "@prisma/client";

import { COUNT_CEILING, countedTo } from "../../common/dto/cursor.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { MinioService } from "../../common/storage/minio.service.js";
import type { Env } from "../../config/env.schema.js";
import { codeHas, codeLeads, foldedHas, PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import { CHIPS } from "../devices/dto/device.dto.js";
import type { ListReleasesDto, PublishReleaseDto, ReleaseCountsView, ReleasePublishView, ReleaseRowView, ReleaseView } from "./dto/release.dto.js";
import { inspect, type ReleaseContents } from "./release-image.js";

// The buckets deploy/minio/init.sh makes for firmware and model images (KEHOACH 10.2).
// The vision image is a model too, so it shares the models bucket.
export const RELEASE_BUCKETS: Record<ReleaseKind, string> = { FIRMWARE: "firmware", MODELS: "models", VISION: "models" };
const KEY_PREFIX = "releases";
const UNIQUE_VIOLATION = "P2002";
const HELD = {
  createdBy: { select: { id: true, name: true } },
  chain: { select: { id: true, chain: true } },
} as const satisfies Prisma.ReleaseInclude;

type Held = Release & { createdBy: { id: string; name: string } | null; chain: { id: string; chain: string } | null };
type Target = Pick<Release, "kind" | "chip" | "board">;
type SentBy = { machine: string; commit: string; chainId: string | null };

function rowOf(release: Held, running = 0): ReleaseRowView {
  return {
    id: release.id,
    running,
    kind: release.kind,
    chip: release.chip,
    board: release.board,
    version: release.version,
    sizeBytes: release.sizeBytes,
    sha256: release.sha256,
    minFwVersion: release.minFwVersion,
    note: release.note,
    machine: release.machine,
    commit: release.commit,
    chain: release.chain,
    run: release.run,
    createdAt: release.createdAt.toISOString(),
    createdBy: release.createdBy,
  };
}

function viewOf(release: Held, running = 0): ReleaseView {
  return { ...rowOf(release, running), contents: release.contents as unknown as ReleaseContents };
}

@Injectable()
export class ReleasesService {
  private readonly log = new Logger(ReleasesService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** One page of releases, newest first, matched and filtered in SQL (KEHOACH 10.12). */
  async list(query: ListReleasesDto): Promise<Page<ReleaseRowView>> {
    const term = query.search?.trim();
    const matched = term
      ? (
          await this.db.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "Release"
             WHERE ${codeHas(Prisma.sql`"version"`, term)}
                OR ${codeHas(Prisma.sql`"board"`, term)}
                OR ${codeHas(Prisma.sql`coalesce("machine", '')`, term)}
                OR ${codeHas(Prisma.sql`coalesce("run", '')`, term)}
                OR ${foldedHas(Prisma.sql`coalesce("note", '')`, term)}
                OR ${codeLeads(Prisma.sql`"sha256"`, term)}
                OR ${codeLeads(Prisma.sql`coalesce("commit", '')`, term)}`
        ).map((one) => one.id)
      : null;
    const where: Prisma.ReleaseWhereInput = {
      AND: [query.kind ? { kind: query.kind } : {}, query.chip ? { chip: query.chip } : {}, matched ? { id: { in: matched } } : {}],
    };
    const [rows, found] = await Promise.all([
      this.db.release.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: query.skip,
        take: query.take,
        include: HELD,
      }),
      this.db.release.count({ where, take: COUNT_CEILING + 1 }),
    ]);
    const running = await this.runningOf(rows);
    return { rows: rows.map((row) => rowOf(row, running.get(row.id))), ...countedTo(found) };
  }

  /** How many releases each kind and each chip has, for the filter's choices. */
  async counts(): Promise<ReleaseCountsView> {
    const grouped = await this.db.release.groupBy({ by: ["kind", "chip"], _count: { _all: true } });
    const counts: ReleaseCountsView = { all: 0, FIRMWARE: 0, MODELS: 0, VISION: 0, esp32s3: 0, esp32s31: 0 };
    for (const row of grouped) {
      counts.all += row._count._all;
      counts[row.kind] += row._count._all;
      const chip = CHIPS.find((one) => one === row.chip);
      if (chip) {
        counts[chip] += row._count._all;
      }
    }
    return counts;
  }

  async get(id: string): Promise<ReleaseView> {
    const release = await this.db.release.findUnique({ where: { id }, include: HELD });
    if (!release) {
      throw new NotFoundException("RELEASE_NOT_FOUND");
    }
    return viewOf(release, (await this.runningOf([release])).get(release.id));
  }

  // How many boards taken in run each release, by what their status and heartbeat last said (KEHOACH 10.10).
  private async runningOf(releases: Pick<Release, "id" | "kind" | "chip" | "board" | "version">[]): Promise<Map<string, number>> {
    if (releases.length === 0) {
      return new Map();
    }
    const [firmware, models, vision] = await Promise.all([
      this.db.device.groupBy({ by: ["chip", "board", "fwVersion"], where: { status: "ACTIVE" }, _count: { _all: true } }),
      this.db.device.groupBy({ by: ["chip", "board", "modelsVersion"], where: { status: "ACTIVE" }, _count: { _all: true } }),
      this.db.device.groupBy({ by: ["chip", "board", "visionVersion"], where: { status: "ACTIVE" }, _count: { _all: true } }),
    ]);
    const key = (chip: string | null, board: string | null, version: string | null) => `${chip}|${board}|${version}`;
    const byKind: Record<ReleaseKind, Map<string, number>> = {
      FIRMWARE: new Map(firmware.map((one) => [key(one.chip, one.board, one.fwVersion), one._count._all])),
      MODELS: new Map(models.map((one) => [key(one.chip, one.board, one.modelsVersion), one._count._all])),
      VISION: new Map(vision.map((one) => [key(one.chip, one.board, one.visionVersion), one._count._all])),
    };
    return new Map(releases.map((one) => [one.id, byKind[one.kind].get(key(one.chip, one.board, one.version)) ?? 0]));
  }

  /** Check a machine's file, keep it in MinIO and register it under that machine; the row names the file only once the
   *  file is there, and a file this target holds already answers with its release (KEHOACH 10.10). */
  async publish(query: PublishReleaseDto, body: Readable, machine: string): Promise<ReleasePublishView> {
    const blob = await this.bytesOf(body);
    if (query.kind === "FIRMWARE" && query.minFwVersion !== undefined) {
      throw new BadRequestException({ message: "VALIDATION_FAILED", fields: ["minFwVersion"] });
    }
    const image = inspect(query.kind, query.chip, blob);
    if (query.version !== undefined && image.version !== query.version) {
      throw new BadRequestException("RELEASE_VERSION_MISMATCH");
    }
    const chain = query.chainId ? await this.chainOf(query.chainId, machine) : null;
    const target: Target = { kind: query.kind, chip: query.chip, board: query.board };
    const sent: SentBy = { machine, commit: query.commit, chainId: chain?.id ?? null };
    const held = await this.heldFile(target, image.sha256);
    if (held) {
      return this.foundAgain(held, sent);
    }
    if (await this.db.release.findUnique({ where: { kind_chip_board_version: { ...target, version: image.version } }, select: { id: true } })) {
      throw new ConflictException("RELEASE_VERSION_TAKEN");
    }
    const id = randomUUID();
    const bucket = RELEASE_BUCKETS[query.kind];
    const objectKey = `${KEY_PREFIX}/${id}.bin`;
    await this.minio.store(bucket, objectKey, blob);
    let release: Held;
    try {
      release = await this.db.$transaction(async (tx) => {
        const made = await tx.release.create({
          data: {
            id,
            ...target,
            version: image.version,
            objectKey,
            sha256: image.sha256,
            sizeBytes: image.sizeBytes,
            minFwVersion: query.minFwVersion ?? null,
            contents: image.contents as unknown as Prisma.InputJsonObject,
            note: query.note?.trim() || null,
            machine,
            commit: query.commit,
            chainId: chain?.id ?? null,
            run: chain?.run ?? null,
          },
          include: HELD,
        });
        if (chain) {
          await tx.chainRelease.create({ data: { chainId: chain.id, releaseId: id } });
        }
        return made;
      });
    } catch (error) {
      await this.minio.remove(bucket, [objectKey]).catch((lost: unknown) => this.log.error(`${bucket}/${objectKey} left behind: ${String(lost)}`));
      // Two sends of one file or version pass the checks together; the unique indexes stop the second.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION) {
        const raced = await this.heldFile(target, image.sha256);
        if (raced) {
          return this.foundAgain(raced, sent);
        }
        throw new ConflictException("RELEASE_VERSION_TAKEN");
      }
      throw error;
    }
    await this.recordSend(release, sent, false);
    return { release: viewOf(release), existing: false };
  }

  // Read past the ceiling rather than stop, so the answer reaches the sender; at twice it, stop all the same.
  private async bytesOf(body: Readable): Promise<Buffer> {
    const ceiling = this.config.get("RELEASE_MAX_BYTES", { infer: true });
    const parts: Buffer[] = [];
    let sizeBytes = 0;
    for await (const chunk of body as AsyncIterable<Buffer>) {
      sizeBytes += chunk.byteLength;
      if (sizeBytes > ceiling * 2) {
        break;
      }
      if (sizeBytes <= ceiling) {
        parts.push(chunk);
      }
    }
    if (sizeBytes > ceiling) {
      throw new PayloadTooLargeException("BODY_TOO_LARGE");
    }
    return Buffer.concat(parts);
  }

  private async chainOf(id: string, machine: string): Promise<{ id: string; run: string | null }> {
    const chain = await this.db.chain.findUnique({ where: { id }, select: { id: true, host: true, run: true } });
    if (!chain) {
      throw new NotFoundException("CHAIN_NOT_FOUND");
    }
    // Only the machine the chain is pinned to holds its run, so no other machine speaks for it (KEHOACH 10.9).
    if (chain.host !== machine) {
      throw new ConflictException("CHAIN_OTHER_MACHINE");
    }
    return { id: chain.id, run: chain.run };
  }

  private heldFile(target: Target, sha256: string): Promise<Held | null> {
    return this.db.release.findUnique({ where: { kind_chip_board_sha256: { ...target, sha256 } }, include: HELD });
  }

  private async foundAgain(held: Held, sent: SentBy): Promise<ReleasePublishView> {
    if (sent.chainId) {
      await this.db.chainRelease.createMany({ data: [{ chainId: sent.chainId, releaseId: held.id }], skipDuplicates: true });
    }
    await this.recordSend(held, sent, true);
    return { release: viewOf(held), existing: true };
  }

  private recordSend(release: Held, sent: SentBy, existing: boolean): Promise<void> {
    return this.audit.record({
      action: AUDIT_ACTIONS.RELEASE_PUBLISH,
      subject: AUDIT_SUBJECTS.RELEASE,
      subjectId: release.id,
      meta: {
        machine: sent.machine,
        name: release.version,
        kind: release.kind,
        chip: release.chip,
        board: release.board,
        sha256: release.sha256,
        sizeBytes: release.sizeBytes,
        commit: sent.commit,
        chainId: sent.chainId,
        existing,
      },
    });
  }
}
