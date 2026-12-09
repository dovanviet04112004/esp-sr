"use client";

import { Meter } from "@cloudflare/kumo";
import { CaretRightIcon, CpuIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Failed } from "@/components/ui/failed";
import { Facts, HomeCard, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill, type Tone } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";

type ServiceName = "postgres" | "redis" | "minio" | "mqtt";
type ServiceState = "UP" | "DOWN" | "OFF";

interface Service {
  name: ServiceName;
  state: ServiceState;
  latencyMs: number | null;
}

interface Worker {
  name: string;
  gpu: boolean;
  commit: string;
  live: boolean;
  beatAt: string;
}

interface Queue {
  waiting: number;
  queued: number;
  queuedGpu: number;
  running: number;
}

/** A table split by month (KEHOACH 10.5): how long it keeps rows, the months it holds, whether next month is ready. */
interface TableKeep {
  table: "Telemetry" | "DeviceEvent" | "SensorReading" | "TrackPoint";
  keepDays: number;
  months: number;
  oldest: string | null;
  nextMonth: boolean;
}

interface Storage {
  databaseBytes: number | null;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  objectsBytes: number | null;
  objectsCount: number | null;
  diskFreeMinPct: number;
  tables: TableKeep[] | null;
}

interface Boards {
  all: number;
  online: number;
  offline: number;
  pending: number;
}

interface Health {
  checkedAt: string;
  services: Service[];
  refused: { topic: string; count: number }[];
  workers: Worker[] | null;
  workerLostS: number;
  queue: Queue | null;
  storage: Storage;
  boards: Boards | null;
}

interface Verdict {
  tone: Tone;
  label: string;
}

const kRereadMs = 5_000;
const kMsPerS = 1000;
const kCommitShown = 8;
const kPercent = 100;
const kSizes = [
  ["terabyte", 1024 ** 4],
  ["gigabyte", 1024 ** 3],
  ["megabyte", 1024 ** 2],
  ["kilobyte", 1024],
] as const;
const SERVICE_TONE: Record<ServiceState, Tone> = { UP: "good", DOWN: "bad", OFF: "idle" };
const ROW = "flex min-h-11 items-center gap-3 px-4 py-2";

function freePctOf(storage: Storage): number | null {
  const { diskTotalBytes: total, diskFreeBytes: free } = storage;
  return total && free !== null ? (free / total) * kPercent : null;
}

/** Whether a machine with a GPU reports now; unknown while Postgres does not answer. */
function gpuLive(health: Health): boolean | null {
  return health.workers ? health.workers.some((one) => one.live && one.gpu) : null;
}

/** Queued work that no reporting machine can take. */
function stuck(health: Health): "queueNoWorker" | "queueNoGpu" | null {
  const { queue, workers } = health;
  if (!queue || !workers) {
    return null;
  }
  if (queue.queued > 0 && !workers.some((one) => one.live)) {
    return "queueNoWorker";
  }
  return queue.queuedGpu > 0 && !gpuLive(health) ? "queueNoGpu" : null;
}

/** The cards that want someone's eye, counted for the header. */
function problemsOf(health: Health): number {
  const freePct = freePctOf(health.storage);
  return [
    health.services.some((one) => one.state === "DOWN"),
    gpuLive(health) === false,
    stuck(health) !== null,
    freePct !== null && freePct < health.storage.diskFreeMinPct,
    (health.storage.tables ?? []).some((one) => !one.nextMonth),
  ].filter(Boolean).length;
}

function useSize(): (bytes: number) => string {
  const format = useFormatter();
  return (bytes) => {
    const [unit, per] = kSizes.find(([, one]) => bytes >= one) ?? (["byte", 1] as const);
    return format.number(bytes / per, { style: "unit", unit, maximumFractionDigits: 1 });
  };
}

/** A card of the page: its state pill beside the title, one link at the right of the strip. */
function Card({
  title,
  verdict,
  link,
  className,
  children,
}: {
  title: string;
  verdict?: Verdict;
  link?: { href: string; label: string };
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <HomeCard
        title={
          <>
            <span className="truncate">{title}</span>
            {verdict ? <StatePill tone={verdict.tone}>{verdict.label}</StatePill> : null}
          </>
        }
        link={link}
      >
        {children}
      </HomeCard>
    </div>
  );
}

function Rows({ children }: { children: ReactNode }) {
  return <ul className="m-0 flex list-none flex-col p-0">{children}</ul>;
}

function Row({ href, children }: { href?: string; children: ReactNode }) {
  return (
    <li className="border-b border-kumo-hairline last:border-0">
      {href ? (
        <Link href={href} className={cn(ROW, "hover:bg-kumo-tint")}>
          {children}
          <CaretRightIcon size={14} className="shrink-0 text-kumo-subtle" aria-hidden />
        </Link>
      ) : (
        <div className={ROW}>{children}</div>
      )}
    </li>
  );
}

function Loading({ rows }: { rows: number }) {
  return (
    <div className="flex flex-col gap-3 p-4">
      {Array.from({ length: rows }, (_, at) => (
        <SkeletonLine key={at} minWidth={45} maxWidth={85} />
      ))}
    </div>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="m-0 px-4 py-3.5 text-pretty text-kumo-subtle">{children}</p>;
}

function ServicesCard({ health }: { health: Health | undefined }) {
  const t = useTranslations("system");
  const down = health?.services.filter((one) => one.state === "DOWN").length ?? 0;
  const verdict: Verdict | undefined = health
    ? down > 0
      ? { tone: "bad", label: t("servicesDown", { count: down }) }
      : { tone: "good", label: t("servicesUp") }
    : undefined;
  return (
    <Card title={t("servicesTitle")} verdict={verdict}>
      {!health ? (
        <Loading rows={4} />
      ) : (
        <Rows>
          {health.services.map((one) => (
            <Row key={one.name}>
              <span className="min-w-0 flex-1 truncate">{t(`service_${one.name}`)}</span>
              {one.latencyMs === null ? null : (
                <span className="shrink-0 text-sm text-kumo-subtle tabular-nums">{t("latency", { ms: one.latencyMs })}</span>
              )}
              <StatePill tone={SERVICE_TONE[one.state]}>{t(`state_${one.state}`)}</StatePill>
            </Row>
          ))}
          <Row>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{t("refusedTitle")}</span>
              <span className="truncate text-sm text-kumo-subtle">
                {health.refused.length === 0 ? t("refusedNone") : health.refused.map((one) => t("refusedTopic", one)).join(" · ")}
              </span>
            </span>
            <span className={cn("shrink-0 font-medium tabular-nums", health.refused.length > 0 && "text-kumo-warning")}>
              {health.refused.reduce((sum, one) => sum + one.count, 0)}
            </span>
          </Row>
        </Rows>
      )}
    </Card>
  );
}

function WorkersCard({ health }: { health: Health | undefined }) {
  const t = useTranslations("system");
  const jobs = useTranslations("jobs");
  const format = useFormatter();
  const gpu = health ? gpuLive(health) : null;
  const verdict: Verdict | undefined =
    gpu === null ? undefined : gpu ? { tone: "good", label: t("gpuReady") } : { tone: "bad", label: t("gpuMissing") };
  // Both instants are the server's, so a browser clock that runs off never says "in 3 seconds".
  const ago = (beatAt: string, checkedAt: string) =>
    format.relativeTime(new Date(Math.min(Date.parse(beatAt), Date.parse(checkedAt))), new Date(checkedAt));
  return (
    <Card title={t("workersTitle")} verdict={verdict}>
      {!health ? (
        <Loading rows={2} />
      ) : !health.workers ? (
        <Quiet>{t("unread")}</Quiet>
      ) : (
        <>
          {health.workers.length === 0 ? (
            <Quiet>{t("workersNone")}</Quiet>
          ) : (
            <Rows>
              {health.workers.map((one) => (
                <Row key={one.name}>
                  <CpuIcon size={16} className="shrink-0 text-kumo-subtle" aria-hidden />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">
                      <span className="font-medium">{one.name}</span>
                      <span className="ms-2 text-sm text-kumo-subtle">{one.gpu ? jobs("gpu") : jobs("cpu")}</span>
                    </span>
                    <span className="truncate text-sm text-kumo-subtle tabular-nums">
                      <span className="font-mono">{one.commit.slice(0, kCommitShown)}</span> · {t("beat", { ago: ago(one.beatAt, health.checkedAt) })}
                    </span>
                  </span>
                  <StatePill tone={one.live ? "good" : "bad"}>{one.live ? t("workerLive") : t("workerLost")}</StatePill>
                </Row>
              ))}
            </Rows>
          )}
          <p className="m-0 border-t border-kumo-hairline px-4 py-2.5 text-sm text-pretty text-kumo-subtle">
            {t("workersHint", { seconds: health.workerLostS })}
          </p>
        </>
      )}
    </Card>
  );
}

function QueueCard({ health }: { health: Health | undefined }) {
  const t = useTranslations("system");
  const jobs = useTranslations("jobs");
  const common = useTranslations("common");
  const format = useFormatter();
  const queue = health?.queue;
  const blocked = health ? stuck(health) : null;
  const verdict: Verdict | undefined = !queue
    ? undefined
    : blocked
      ? { tone: "bad", label: t(blocked) }
      : queue.waiting + queue.queued + queue.running === 0
        ? { tone: "good", label: t("queueClear") }
        : { tone: "good", label: t("queueFlowing") };
  const rows = queue
    ? [
        { status: "RUNNING", count: queue.running, detail: null },
        { status: "QUEUED", count: queue.queued, detail: queue.queuedGpu > 0 ? t("queuedGpu", { count: queue.queuedGpu }) : null },
        { status: "WAITING", count: queue.waiting, detail: null },
      ]
    : [];
  return (
    <Card title={t("queueTitle")} verdict={verdict} link={{ href: "/jobs", label: common("seeAll") }}>
      {!health ? (
        <Loading rows={3} />
      ) : !queue ? (
        <Quiet>{t("unread")}</Quiet>
      ) : (
        <Rows>
          {rows.map((row) => (
            <Row key={row.status} href={`/jobs?status=${row.status}`}>
              <span className="min-w-0 flex-1 truncate">
                {jobs(`status_${row.status}`)}
                {row.detail ? <span className="text-sm text-kumo-subtle"> · {row.detail}</span> : null}
              </span>
              <span className={cn("shrink-0 font-medium tabular-nums", row.status === "QUEUED" && blocked && "text-kumo-danger")}>
                {format.number(row.count)}
              </span>
            </Row>
          ))}
        </Rows>
      )}
    </Card>
  );
}

function DiskCard({ health, className }: { health: Health | undefined; className?: string }) {
  const t = useTranslations("system");
  const common = useTranslations("common");
  const format = useFormatter();
  const size = useSize();
  const storage = health?.storage;
  const freePct = storage ? freePctOf(storage) : null;
  const pct = (value: number) => format.number(value / kPercent, { style: "percent", maximumFractionDigits: 0 });
  const verdict: Verdict | undefined = !storage
    ? undefined
    : freePct === null
      ? { tone: "idle", label: t("diskUnknown") }
      : freePct < storage.diskFreeMinPct
        ? { tone: "bad", label: t("diskLow", { pct: pct(freePct) }) }
        : { tone: "good", label: t("diskFree", { pct: pct(freePct) }) };
  const sized = (bytes: number | null | undefined) => (bytes === null || bytes === undefined ? common("empty") : size(bytes));
  const total = storage?.diskTotalBytes ?? null;
  const free = storage?.diskFreeBytes ?? null;
  return (
    <Card title={t("diskTitle")} verdict={verdict} className={className}>
      {!storage ? (
        <Loading rows={3} />
      ) : (
        <div className="@container/disk flex flex-col gap-3 p-4">
          {freePct !== null && total !== null && free !== null ? (
            <Meter
              label={t("diskUsed")}
              value={kPercent - freePct}
              customValue={t("diskOf", { used: size(total - free), total: size(total) })}
              indicatorClassName={
                freePct < storage.diskFreeMinPct
                  ? "from-kumo-danger via-kumo-danger to-kumo-danger"
                  : "from-kumo-success via-kumo-success to-kumo-success"
              }
            />
          ) : (
            <p className="m-0 text-pretty text-kumo-subtle">{t("diskNone")}</p>
          )}
          <div className="grid gap-y-2 @lg/disk:grid-cols-2 @lg/disk:gap-x-8 @lg/disk:gap-y-0 @max-lg/disk:[&>dl:first-child>div:last-child]:border-b">
            <Facts
              rows={[
                [t("diskFreeRow"), <span key="free" className="tabular-nums">{sized(free)}</span>],
                [t("diskFloor"), <span key="floor" className="tabular-nums">{pct(storage.diskFreeMinPct)}</span>],
              ]}
            />
            <Facts
              rows={[
                [t("database"), <span key="db" className="tabular-nums">{sized(storage.databaseBytes)}</span>],
                [
                  t("objects"),
                  <span key="objects" className="tabular-nums">
                    {storage.objectsBytes === null || storage.objectsCount === null
                      ? common("empty")
                      : t("objectsValue", { size: size(storage.objectsBytes), count: storage.objectsCount })}
                  </span>,
                ],
              ]}
            />
          </div>
        </div>
      )}
    </Card>
  );
}

/** The tables that grow with every board, each with its keep and months; red when next month's partition is missing. */
function TablesCard({ health }: { health: Health | undefined }) {
  const t = useTranslations("system");
  const tables = health?.storage.tables;
  const missing = tables?.filter((one) => !one.nextMonth).length ?? 0;
  const verdict: Verdict | undefined = !tables
    ? undefined
    : missing > 0
      ? { tone: "bad", label: t("tablesMissing", { count: missing }) }
      : { tone: "good", label: t("tablesReady") };
  return (
    <Card title={t("tablesTitle")} verdict={verdict}>
      {!health ? (
        <Loading rows={3} />
      ) : !tables ? (
        <Quiet>{t("unread")}</Quiet>
      ) : (
        <Rows>
          {tables.map((one) => (
            <Row key={one.table}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{t(`table_${one.table}`)}</span>
                <span className="truncate text-sm text-kumo-subtle tabular-nums">
                  {t("tableLine", { days: one.keepDays, months: one.months, oldest: one.oldest ?? "—" })}
                </span>
              </span>
              {one.nextMonth ? null : <StatePill tone="bad">{t("tableNextMissing")}</StatePill>}
            </Row>
          ))}
        </Rows>
      )}
    </Card>
  );
}

/** The fleet as the overview counts it, each number leading to the list filtered to it. */
function BoardsCard({ health }: { health: Health | undefined }) {
  const t = useTranslations("system");
  const overview = useTranslations("overview");
  const common = useTranslations("common");
  const boards = health?.boards;
  const verdict: Verdict | undefined = !boards
    ? undefined
    : boards.online + boards.offline === 0
      ? { tone: "idle", label: t("boardsNone") }
      : boards.offline > 0
        ? { tone: "waiting", label: t("boardsOffline", { count: boards.offline }) }
        : { tone: "good", label: t("boardsAllOnline") };
  const rows = boards
    ? [
        { key: "online", label: overview("fleetOnline"), value: overview("fleetOf", { count: boards.online, total: boards.online + boards.offline }), warn: false },
        { key: "offline", label: overview("fleetOffline"), value: overview("boards", { count: boards.offline }), warn: boards.offline > 0 },
        { key: "pending", label: overview("fleetPending"), value: overview("boards", { count: boards.pending }), warn: boards.pending > 0 },
      ]
    : [];
  return (
    <Card title={overview("fleetTitle")} verdict={verdict} link={{ href: "/devices", label: common("seeAll") }}>
      {!health ? (
        <Loading rows={3} />
      ) : !boards ? (
        <Quiet>{t("unread")}</Quiet>
      ) : (
        <Rows>
          {rows.map((row) => (
            <Row key={row.key} href={`/devices?show=${row.key}`}>
              <span className="min-w-0 flex-1 truncate">{row.label}</span>
              <span className={cn("shrink-0 font-medium tabular-nums", row.warn && "text-kumo-warning")}>{row.value}</span>
            </Row>
          ))}
        </Rows>
      )}
    </Card>
  );
}

/** The Sức khoẻ tab of Hệ thống: what the api depends on and what waits on it, read again every few seconds (KEHOACH 10.12). */
export default function SystemPage() {
  const t = useTranslations("system");
  const format = useFormatter();
  const asked = useQuery({ queryKey: ["system", "health"], queryFn: () => api<Health>("/system/health"), refetchInterval: kRereadMs });
  const health = asked.data;
  const problems = health ? problemsOf(health) : 0;
  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead", { seconds: kRereadMs / kMsPerS })}
        meta={
          health ? (
            <>
              <StatePill tone={problems > 0 ? "bad" : "good"}>{problems > 0 ? t("problems", { count: problems }) : t("allGood")}</StatePill>
              <span className="text-sm text-kumo-subtle tabular-nums">
                {t("checkedAt", { time: format.dateTime(new Date(health.checkedAt), { hour: "2-digit", minute: "2-digit", second: "2-digit" }) })}
              </span>
            </>
          ) : null
        }
      />
      <PageLayout>
        <div className="flex flex-col gap-4">
          {asked.isError ? <Failed onRetry={() => void asked.refetch()} /> : null}
          {asked.isError && !health ? null : (
            <div className="@container/system">
              <div className="grid grid-flow-row-dense items-start gap-4 @2xl/system:grid-cols-2 @5xl/system:grid-cols-3">
                <ServicesCard health={health} />
                <WorkersCard health={health} />
                <QueueCard health={health} />
                <DiskCard health={health} className="@2xl/system:col-span-2" />
                <BoardsCard health={health} />
                <TablesCard health={health} />
              </div>
            </div>
          )}
        </div>
      </PageLayout>
    </>
  );
}
