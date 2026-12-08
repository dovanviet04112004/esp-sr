import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DetectLabelSource, Prisma } from "@prisma/client";

import type { Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { metered, MinioService } from "../../common/storage/minio.service.js";
import { NotZipError, unsafeEntries, zipEntryBytes, zipIndex, type ZipEntry } from "../../common/storage/zip-index.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS } from "../audit/audit-actions.js";
import { AuditService } from "../audit/audit.service.js";
import type { DetectLabelsView, ListPackagesDto, PackageLabelDto, PackageLabelsView, PackageView } from "./dto/package.dto.js";

export const PACKAGE_BUCKET = "models";
// The worker reads <name>.json here, and every zip sits here under its package's id (KEHOACH 10.9).
export const PACKAGE_PREFIX = "packages/detect";
// data.yaml carries a class list; COCO's 80 names take under 1 KB.
const YAML_MAX_BYTES = 1_048_576;
// A directory this large lists over a million files, past any split a package carries.
const DIRECTORY_MAX_BYTES = 134_217_728;
const NEEDED_SPLITS = ["train", "val"] as const;

type Held = Prisma.DetectPackageGetPayload<{ include: { createdBy: { select: { name: true } } } }>;

interface Checked {
  classes: string[];
  /** names_vi in class order, or null when data.yaml has none. */
  labels: string[] | null;
  images: { train: number; val: number; test: number };
  unpackedBytes: number;
}

// A YAML scalar as data.yaml writes a class name: bare with an optional comment, or quoted.
function scalar(text: string): string | null {
  const held = text.trim();
  const quote = held[0];
  if (quote === '"' || quote === "'") {
    const end = held.lastIndexOf(quote);
    if (end <= 0) {
      return null;
    }
    const inner = held.slice(1, end);
    return quote === "'" ? inner.replaceAll("''", "'") : inner.replaceAll('\\"', '"');
  }
  const bare = held.replace(/\s+#.*$/, "").trim();
  return bare === "" ? null : bare;
}

// [a, 'b c', "d"]: commas outside quotes part the items.
function flowList(text: string): string[] | null {
  const held = text.replace(/\s+#.*$/, "").trim();
  if (!held.startsWith("[") || !held.endsWith("]")) {
    return null;
  }
  const items: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const char of held.slice(1, -1)) {
    if (quote) {
      quote = char === quote ? null : quote;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ",") {
      items.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim() !== "") {
    items.push(current);
  }
  const names = items.map(scalar);
  return names.length > 0 && names.every((one): one is string => one !== null) ? names : null;
}

function keyLine(key: string): RegExp {
  return new RegExp(`^${key}\\s*:`);
}

/** Whether data.yaml names this top-level key at all. */
export function hasKey(yaml: string, key: string): boolean {
  return yaml.replaceAll("\r", "").split("\n").some((line) => keyLine(key).test(line));
}

/** The list under a top-level key of a data.yaml in class order, names or names_vi: a block list, a flow list, or a map
 *  of 0..n-1 to names; null when the key holds none of the three, as Ultralytics writes them. */
export function classListOf(yaml: string, key: string): string[] | null {
  const lines = yaml.replaceAll("\r", "").split("\n");
  const at = lines.findIndex((line) => keyLine(key).test(line));
  if (at < 0) {
    return null;
  }
  const inline = (lines[at] ?? "").replace(keyLine(key), "").trim();
  if (inline.startsWith("[")) {
    return flowList(inline);
  }
  if (inline !== "" && !inline.startsWith("#")) {
    return null;
  }
  const list: string[] = [];
  const byIndex = new Map<number, string>();
  for (const line of lines.slice(at + 1)) {
    const bare = line.trim();
    if (bare === "" || bare.startsWith("#")) {
      continue;
    }
    if (!/^\s/.test(line) && !line.startsWith("-")) {
      break;
    }
    const item = /^\s*-\s+(.*)$/.exec(line);
    const pair = /^\s+(\d+)\s*:\s*(.*)$/.exec(line);
    const name = scalar((item ?? pair)?.[item ? 1 : 2] ?? "");
    if (name === null || (item && pair)) {
      return null;
    }
    if (item) {
      list.push(name);
    } else if (pair) {
      byIndex.set(Number(pair[1]), name);
    } else {
      return null;
    }
  }
  if (list.length > 0 && byIndex.size === 0) {
    return list;
  }
  const ordered = Array.from({ length: byIndex.size }, (_, index) => byIndex.get(index));
  return byIndex.size > 0 && list.length === 0 && ordered.every((one): one is string => one !== undefined) ? ordered : null;
}

function labelsOf(checked: Checked, packageId: string): Prisma.DetectLabelCreateManyInput[] {
  return checked.classes.flatMap((name, at) => {
    const label = checked.labels?.[at]?.trim() ?? "";
    return label === "" ? [] : [{ name, label, source: DetectLabelSource.PACKAGE, packageId }];
  });
}

function filesUnder(entries: ZipEntry[], prefix: string): number {
  return entries.filter((entry) => !entry.directory && entry.name.startsWith(prefix) && entry.name.length > prefix.length).length;
}

function viewOf(held: Held): PackageView {
  return {
    id: held.id,
    name: held.name,
    sha256: held.sha256,
    sizeBytes: Number(held.sizeBytes),
    unpackedBytes: Number(held.unpackedBytes),
    classes: held.classes,
    images: held.images as unknown as PackageView["images"],
    createdBy: held.createdBy?.name ?? null,
    createdAt: held.createdAt.toISOString(),
  };
}

/** Detect packages a training place uploads as one zip, model.pt and data/ at its root (KEHOACH 3.18, 10.9). */
@Injectable()
export class PackagesService {
  constructor(
    private readonly db: PrismaService,
    private readonly minio: MinioService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async list(query: ListPackagesDto): Promise<Page<PackageView>> {
    const [rows, total] = await Promise.all([
      this.db.detectPackage.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: query.skip,
        take: query.take,
        include: { createdBy: { select: { name: true } } },
      }),
      this.db.detectPackage.count(),
    ]);
    return { rows: rows.map(viewOf), total };
  }

  /** Stream one zip into MinIO, check its directory and class names, and keep it as a package; a refused one is dropped. */
  async upload(name: string, body: Readable, declaredBytes: number | null, viewer: Viewer): Promise<PackageView> {
    const maxBytes = this.config.get("PACKAGE_MAX_BYTES", { infer: true });
    if (declaredBytes !== null && declaredBytes > maxBytes) {
      throw new PayloadTooLargeException("BODY_TOO_LARGE");
    }
    if (await this.db.detectPackage.findUnique({ where: { name }, select: { id: true } })) {
      throw new ConflictException("PACKAGE_TAKEN");
    }
    const id = randomUUID();
    const key = `${PACKAGE_PREFIX}/${id}.zip`;
    const sent = metered(body, maxBytes);
    try {
      await this.minio.storeStream(PACKAGE_BUCKET, key, sent.body, declaredBytes ?? undefined);
    } catch (error) {
      sent.release();
      await this.drop(key);
      throw error;
    }
    const sizeBytes = sent.sizeBytes();
    let made: Held;
    let checked: Checked;
    try {
      checked = await this.checked(key, sizeBytes, maxBytes);
      const labels = labelsOf(checked, id);
      made = await this.db
        .$transaction(async (tx) => {
          const row = await tx.detectPackage.create({
            data: {
              id,
              name,
              objectKey: key,
              sha256: sent.sha256(),
              sizeBytes: BigInt(sizeBytes),
              unpackedBytes: BigInt(checked.unpackedBytes),
              classes: checked.classes,
              images: checked.images,
              createdById: viewer.userId,
            },
            include: { createdBy: { select: { name: true } } },
          });
          // One label a class name for every model, so a package fills only the names still without one.
          await tx.detectLabel.createMany({ data: labels, skipDuplicates: true });
          return row;
        })
        .catch((error: unknown) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            throw new ConflictException("PACKAGE_TAKEN");
          }
          throw error;
        });
      await this.manifest(made);
    } catch (error) {
      await this.drop(key);
      throw error;
    }
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.PACKAGE_UPLOAD,
      subject: AUDIT_SUBJECTS.PACKAGE,
      subjectId: made.id,
      meta: { name, sha256: made.sha256, sizeBytes, classes: checked.classes.length, images: checked.images },
    });
    return viewOf(made);
  }

  private async checked(key: string, sizeBytes: number, maxBytes: number): Promise<Checked> {
    let entries: ZipEntry[];
    try {
      entries = await zipIndex(this.minio, PACKAGE_BUCKET, key, sizeBytes, DIRECTORY_MAX_BYTES);
    } catch (error) {
      if (error instanceof NotZipError) {
        throw new BadRequestException("PACKAGE_NOT_ZIP");
      }
      throw error;
    }
    if (unsafeEntries(entries, maxBytes)) {
      throw new BadRequestException("PACKAGE_UNSAFE");
    }
    const files = entries.filter((entry) => !entry.directory);
    const yaml = files.find((entry) => entry.name === "data/data.yaml");
    const laidOut =
      files.some((entry) => entry.name === "model.pt") &&
      yaml !== undefined &&
      NEEDED_SPLITS.every((split) => filesUnder(entries, `data/images/${split}/`) > 0 && filesUnder(entries, `data/labels/${split}/`) > 0);
    if (!laidOut || !yaml) {
      throw new BadRequestException("PACKAGE_LAYOUT");
    }
    let text: string;
    try {
      text = (await zipEntryBytes(this.minio, PACKAGE_BUCKET, key, yaml, YAML_MAX_BYTES)).toString("utf8");
    } catch (error) {
      if (error instanceof NotZipError) {
        throw new BadRequestException("PACKAGE_NAMES");
      }
      throw error;
    }
    const classes = classListOf(text, "names");
    if (!classes) {
      throw new BadRequestException("PACKAGE_NAMES");
    }
    const labels = hasKey(text, "names_vi") ? classListOf(text, "names_vi") : null;
    if (hasKey(text, "names_vi") && (labels === null || labels.length !== classes.length)) {
      throw new BadRequestException("PACKAGE_NAMES_VI");
    }
    return {
      classes,
      labels,
      images: { train: filesUnder(entries, "data/images/train/"), val: filesUnder(entries, "data/images/val/"), test: filesUnder(entries, "data/images/test/") },
      unpackedBytes: entries.reduce((sum, entry) => sum + entry.sizeBytes, 0),
    };
  }

  /** Every class's Vietnamese label, for the web to show and search classes by. */
  async labels(): Promise<DetectLabelsView> {
    const rows = await this.db.detectLabel.findMany({ orderBy: { name: "asc" }, select: { name: true, label: true, source: true } });
    return { rows };
  }

  /** One package's classes in data.yaml's order with the label each has now. */
  async packageLabels(id: string): Promise<PackageLabelsView> {
    const held = await this.db.detectPackage.findUnique({ where: { id }, select: { classes: true } });
    if (!held) {
      throw new NotFoundException("PACKAGE_NOT_FOUND");
    }
    const found = await this.db.detectLabel.findMany({ where: { name: { in: held.classes } } });
    const byName = new Map(found.map((one) => [one.name, one]));
    return { rows: held.classes.map((name) => ({ name, label: byName.get(name)?.label ?? null, source: byName.get(name)?.source ?? null })) };
  }

  /** Write the labels a person gave a package's classes; a blank one takes the label off, so the web shows the name. */
  async setLabels(id: string, labels: PackageLabelDto[], viewer: Viewer): Promise<PackageLabelsView> {
    const held = await this.db.detectPackage.findUnique({ where: { id }, select: { classes: true, name: true } });
    if (!held) {
      throw new NotFoundException("PACKAGE_NOT_FOUND");
    }
    const classes = new Set(held.classes);
    const unknown = labels.find((one) => !classes.has(one.name));
    if (unknown) {
      throw new BadRequestException({ message: "PACKAGE_CLASS_UNKNOWN", fields: [unknown.name] });
    }
    const set = labels.filter((one) => one.label.trim() !== "");
    const cleared = labels.filter((one) => one.label.trim() === "").map((one) => one.name);
    await this.db.$transaction([
      ...set.map((one) =>
        this.db.detectLabel.upsert({
          where: { name: one.name },
          create: { name: one.name, label: one.label.trim(), source: DetectLabelSource.PERSON, packageId: id, updatedById: viewer.userId },
          update: { label: one.label.trim(), source: DetectLabelSource.PERSON, packageId: id, updatedById: viewer.userId },
        }),
      ),
      this.db.detectLabel.deleteMany({ where: { name: { in: cleared } } }),
    ]);
    await this.audit.record({
      actorId: viewer.userId,
      action: AUDIT_ACTIONS.PACKAGE_LABELS,
      subject: AUDIT_SUBJECTS.PACKAGE,
      subjectId: id,
      meta: { name: held.name, set: set.length, cleared: cleared.length },
    });
    return this.packageLabels(id);
  }

  // The worker finds a package by name; a manifest that cannot be written takes the row back with it.
  private async manifest(made: Held): Promise<void> {
    const body = {
      name: made.name,
      key: made.objectKey,
      sha256: made.sha256,
      sizeBytes: Number(made.sizeBytes),
      unpackedBytes: Number(made.unpackedBytes),
      classes: made.classes,
    };
    try {
      await this.minio.put(PACKAGE_BUCKET, `${PACKAGE_PREFIX}/${made.name}.json`, `${JSON.stringify(body, null, 1)}\n`);
    } catch {
      await this.db.detectPackage.delete({ where: { id: made.id } });
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
  }

  private async drop(key: string): Promise<void> {
    try {
      await this.minio.remove(PACKAGE_BUCKET, [key]);
    } catch {
      return;
    }
  }
}
