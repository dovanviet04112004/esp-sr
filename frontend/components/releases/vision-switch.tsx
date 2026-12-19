"use client";

import { Banner, Button, Checkbox, Input, InputGroup, LayerDialog, Loader, Radio } from "@cloudflare/kumo";
import { ArrowsClockwiseIcon, CheckCircleIcon, CircleIcon, MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNow, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { LINE_MAX, OBJECTS_MAX } from "@/components/activities/activity-form";
import { templatesOf } from "@/components/activities/shared";
import { useClassName } from "@/components/captures/shared";
import { BoardCard } from "@/components/devices/device-cards";
import { Failed } from "@/components/ui/failed";
import { useNotify } from "@/components/ui/notify";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api, ApiError } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { ROLLOUT_KEYS, type DeviceDetail } from "@/lib/socket";

// An ended switch stays on the board's page this long, so its end is seen, then the card goes.
const kEndedShownMs = 60 * 60 * 1000;
const kMinuteMs = 60 * 1000;

interface Picture {
  activityId: string;
  activityName: string;
  position: number;
  objects: string[];
}

const LINES = ["sayAsk", "sayMissing"] as const;
type Line = (typeof LINES)[number];
type EmptiedPicture = Picture & Record<Line, string | null>;

interface Plan {
  releaseId: string;
  version: string;
  classes: { name: string; label: string | null }[];
  pictures: EmptiedPicture[];
  sets: { id: string; name: string; activities: number; emptied: number }[];
}

type Way = "PICKS" | "SET";

type Step = "SET" | "OTA" | "PRUNE" | "DONE" | "CANCELLED";

interface VisionSwitch {
  id: string;
  deviceId: string;
  releaseId: string;
  version: string;
  step: Step;
  picks: Picture[];
  dropped: Picture[];
  target: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
}

const keyOf = (one: { activityId: string; position: number }) => `${one.activityId}:${one.position}`;
const folded = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").toLowerCase();

/** One picture the new model would leave empty: the model's classes to tick, and the picture's own lines to fix in the
 *  same press; a line left empty names what is ticked. */
function PictureFix({
  picture,
  classes,
  picked,
  lines,
  fault,
  onToggle,
  onLine,
}: {
  picture: EmptiedPicture;
  classes: Plan["classes"];
  picked: { name: string; label: string }[];
  lines: Record<Line, string>;
  fault: (line: Line) => string | undefined;
  onToggle: (name: string) => void;
  onLine: (line: Line, text: string) => void;
}) {
  const t = useTranslations("rollouts");
  const words = useTranslations("activities");
  const className = useClassName();
  const full = picture.objects.length + picked.length >= OBJECTS_MAX;
  const template = templatesOf("", [{ kind: "PHOTO", objects: picked }]).actions[0];
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 flex flex-col gap-0.5 p-0">
        <span className="font-medium">{t("fixPicture", { activity: picture.activityName, n: picture.position + 1 })}</span>
        <span className="text-sm text-pretty text-kumo-subtle">{t("fixAsks", { objects: picture.objects.map(className).join(", ") })}</span>
      </legend>
      <div className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-md border border-kumo-line p-2">
        {classes.length === 0 ? <span className="text-sm text-kumo-subtle">{t("fixNoMatch")}</span> : null}
        {classes.map((one) => {
          const on = picked.some((mine) => mine.name === one.name);
          return (
            <label key={one.name} className="flex min-h-9 cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
              <Checkbox checked={on} disabled={!on && full} onCheckedChange={() => onToggle(one.name)} aria-label={one.label ?? one.name} />
              <span>
                {one.label ?? one.name}
                {one.label ? <span className="ml-1 font-mono text-sm text-kumo-subtle">{one.name}</span> : null}
              </span>
            </label>
          );
        })}
      </div>
      {full ? <span className="text-sm text-kumo-subtle">{t("fixFull", { max: OBJECTS_MAX })}</span> : null}
      {LINES.map((line) => (
        <Input
          key={line}
          label={words(line)}
          placeholder={(line === "sayAsk" ? template?.ask : template?.missing) ?? ""}
          maxLength={LINE_MAX}
          value={lines[line]}
          error={fault(line)}
          onChange={(event) => onLine(line, event.target.value)}
        />
      ))}
      {picture.sayAsk || picture.sayMissing ? <span className="text-sm text-pretty text-kumo-subtle">{t("fixOwnLines")}</span> : null}
    </fieldset>
  );
}

/** Sửa việc rồi đổi (KEHOACH 10.10), in one press: either the pictures the release's model would leave without an object it
 *  knows are given some of its classes, or the board moves to another set of work, which that model sees whole. */
export function FixObjectsDialog({
  device,
  release,
  onDone,
  onClose,
}: {
  device: DeviceDetail;
  release: { id: string; version: string };
  onDone: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("rollouts");
  const common = useTranslations("common");
  const faultOf = useFault();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [way, setWay] = useState<Way>("PICKS");
  const [ticked, setTicked] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, Partial<Record<Line, string>>>>({});
  const [setId, setSetId] = useState("");
  const [search, setSearch] = useState("");
  const plan = useQuery({
    queryKey: ROLLOUT_KEYS.switchPlan(device.deviceId, release.id),
    queryFn: () => api<Plan>(`/rollouts/${device.deviceId}/vision-switch/plan?releaseId=${release.id}`),
  });
  const [pictures, sets] = [plan.data?.pictures ?? [], plan.data?.sets ?? []];
  const linesOf = (one: EmptiedPicture): Record<Line, string> => ({ sayAsk: one.sayAsk ?? "", sayMissing: one.sayMissing ?? "", ...typed[keyOf(one)] });
  const pickOf = (one: EmptiedPicture) => {
    const lines = linesOf(one);
    const changed = LINES.filter((line) => (lines[line].trim() || null) !== one[line]).map((line) => [line, lines[line].trim() || null]);
    return { activityId: one.activityId, position: one.position, objects: ticked[keyOf(one)] ?? [], ...Object.fromEntries(changed) };
  };
  const go = useMutation({
    mutationFn: () =>
      api<VisionSwitch>(`/rollouts/${device.deviceId}/vision-switch`, {
        method: "POST",
        json: { releaseId: release.id, ...(way === "SET" ? { setId } : { picks: pictures.map(pickOf) }) },
      }),
    onSuccess: () => {
      notify.done(t("fixStarted"), t("fixStartedLead"));
      void queryClient.invalidateQueries({ queryKey: ROLLOUT_KEYS.all });
      onDone();
    },
    onError: notify.failed,
  });
  const refused = go.error instanceof ApiError ? go.error : null;
  const ready = way === "SET" ? setId !== "" : pictures.length > 0 && pictures.every((one) => (ticked[keyOf(one)] ?? []).length > 0);
  const term = folded(search.trim());
  const classes = (plan.data?.classes ?? []).filter((one) => term === "" || folded(`${one.label ?? ""} ${one.name}`).includes(term));
  const labelOf = (name: string) => plan.data?.classes.find((one) => one.name === name)?.label ?? name;
  const toggle = (picture: Picture, name: string) =>
    setTicked((held) => {
      const now = held[keyOf(picture)] ?? [];
      return { ...held, [keyOf(picture)]: now.includes(name) ? now.filter((one) => one !== name) : [...now, name] };
    });

  let body: ReactNode;
  if (plan.isPending) {
    body = (
      <div className="flex flex-col gap-3">
        {Array.from({ length: 3 }, (_, at) => (
          <SkeletonLine key={at} minWidth={40} maxWidth={80} />
        ))}
      </div>
    );
  } else if (plan.isError) {
    body = <Failed onRetry={() => void plan.refetch()} error={plan.error} />;
  } else if (pictures.length === 0) {
    body = <p className="m-0 text-pretty text-kumo-subtle">{t("fixNone")}</p>;
  } else {
    body = (
      <div className="flex flex-col gap-4">
        <Radio.Group appearance="card" controlPosition="start" value={way} onValueChange={(next) => setWay(next as Way)}>
          <Radio.Legend className="sr-only">{t("fixWay")}</Radio.Legend>
          <Radio.Item value="PICKS" label={t("fixWayPicks")} description={t("fixWayPicksLead")} />
          <Radio.Item value="SET" label={t("fixWaySet")} description={t("fixWaySetLead")} />
        </Radio.Group>
        {way === "PICKS" ? (
          <>
            <InputGroup>
              <InputGroup.Addon>
                <MagnifyingGlassIcon />
              </InputGroup.Addon>
              <InputGroup.Input type="search" value={search} placeholder={t("fixSearch")} aria-label={t("fixSearch")} onChange={(event) => setSearch(event.target.value)} />
            </InputGroup>
            {pictures.map((picture, at) => (
              <PictureFix
                key={keyOf(picture)}
                picture={picture}
                classes={classes}
                picked={(ticked[keyOf(picture)] ?? []).map((name) => ({ name, label: labelOf(name) }))}
                lines={linesOf(picture)}
                fault={(line) => (refused?.fields.includes(`picks.${at}.${line}`) ? faultOf(refused) : undefined)}
                onToggle={(name) => toggle(picture, name)}
                onLine={(line, text) => setTyped((held) => ({ ...held, [keyOf(picture)]: { ...held[keyOf(picture)], [line]: text } }))}
              />
            ))}
          </>
        ) : sets.length === 0 ? (
          <p className="m-0 text-pretty text-kumo-subtle">{t("fixNoSets")}</p>
        ) : (
          <Radio.Group appearance="card" controlPosition="start" value={setId} onValueChange={(next) => setSetId(String(next))}>
            <Radio.Legend>{t("fixSetPick")}</Radio.Legend>
            {sets.map((one) => (
              <Radio.Item
                key={one.id}
                value={one.id}
                disabled={one.emptied > 0}
                label={one.name}
                description={
                  <span className="flex flex-col gap-0.5 text-pretty">
                    <span>{t("fixSetWorks", { count: one.activities })}</span>
                    {one.emptied > 0 ? <span className="text-kumo-danger">{t("fixSetEmptied", { count: one.emptied })}</span> : null}
                  </span>
                }
              />
            ))}
          </Radio.Group>
        )}
      </div>
    );
  }

  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("fixTitle", { version: release.version })}</LayerDialog.Title>
        <LayerDialog.Description>{t("fixLead", { board: device.name ?? device.deviceId })}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="-mx-1 max-h-[min(32rem,60dvh)] overflow-y-auto px-1">{body}</div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={go.isPending} disabled={!ready} onClick={() => go.mutate()}>
            {t(way === "SET" ? "fixGoSet" : "fixGo")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

function StepLine({ state, children }: { state: "done" | "now" | "later"; children: ReactNode }) {
  const icon =
    state === "done" ? <CheckCircleIcon weight="fill" className="text-kumo-success" /> : state === "now" ? <Loader size="sm" /> : <CircleIcon className="text-kumo-subtle" />;
  return (
    <li className="flex items-start gap-2">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className={state === "later" ? "text-kumo-subtle" : undefined}>{children}</span>
    </li>
  );
}

/** Đổi model: the steps of the board's vision model switch while it runs and for a while after it ends (KEHOACH 10.10). */
export function VisionSwitchCard({ device }: { device: DeviceDetail }) {
  const t = useTranslations("rollouts");
  const className = useClassName();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const now = useNow({ updateInterval: kMinuteMs }).getTime();
  const held = useQuery({
    queryKey: ROLLOUT_KEYS.switchOf(device.deviceId),
    queryFn: () => api<VisionSwitch | null>(`/rollouts/${device.deviceId}/vision-switch`),
  });
  const press = (path: "cancel" | "retry") => () => api<VisionSwitch>(`/rollouts/${device.deviceId}/vision-switch/${path}`, { method: "POST" });
  const reread = () => void queryClient.invalidateQueries({ queryKey: ROLLOUT_KEYS.all });
  const cancel = useMutation({ mutationFn: press("cancel"), onSuccess: reread, onError: notify.failed });
  const retry = useMutation({ mutationFn: press("retry"), onSuccess: reread, onError: notify.failed });
  const one = held.data;
  const ended = one?.step === "DONE" || one?.step === "CANCELLED";
  if (!one || (ended && now - Date.parse(one.updatedAt) > kEndedShownMs)) {
    return null;
  }
  const order: Step[] = ["SET", "OTA", "PRUNE", "DONE"];
  const at = order.indexOf(one.step);
  const stateOf = (step: Step): "done" | "now" | "later" => {
    if (one.step === "CANCELLED") {
      return "later";
    }
    const mine = order.indexOf(step);
    return mine < at || one.step === "DONE" ? "done" : mine === at ? "now" : "later";
  };
  const added = one.picks.flatMap((pick) => pick.objects).map(className);
  const dropped = one.dropped.flatMap((pick) => pick.objects).map(className);
  const summary = one.step === "DONE" ? t("switchDone") : one.step === "CANCELLED" ? t("switchCancelled") : t("switchRunning", { version: one.version });
  return (
    <BoardCard title={t("switchTitle")} summary={summary} section="update">
      <div className="flex flex-col gap-4">
        <ol className="m-0 flex list-none flex-col gap-2 p-0">
          {one.target ? (
            <>
              <StepLine state={one.step === "SET" ? "now" : stateOf("OTA")}>{t("switchStepOta", { version: one.version })}</StepLine>
              <StepLine state={stateOf("PRUNE")}>{t("switchStepMove", { set: one.target.name })}</StepLine>
            </>
          ) : (
            <>
              <StepLine state={stateOf("SET")}>{t("switchStepSet", { objects: added.join(", ") })}</StepLine>
              <StepLine state={stateOf("OTA")}>{t("switchStepOta", { version: one.version })}</StepLine>
              <StepLine state={stateOf("PRUNE")}>
                {one.step === "DONE" && dropped.length === 0 ? t("switchKept") : t("switchStepPrune", { objects: dropped.join(", ") || "—" })}
              </StepLine>
            </>
          )}
        </ol>
        {one.step === "CANCELLED" ? <Banner variant="alert" description={t(one.target ? "switchCancelledSet" : "switchCancelledLead")} className="text-pretty" /> : null}
        {ended ? null : (
          <div className="flex flex-wrap gap-2">
            {one.step === "OTA" ? (
              <Button variant="secondary" icon={ArrowsClockwiseIcon} loading={retry.isPending} disabled={!device.online} onClick={() => retry.mutate()}>
                {t("switchRetry")}
              </Button>
            ) : null}
            <Button variant="ghost" icon={XIcon} loading={cancel.isPending} onClick={() => cancel.mutate()}>
              {t("switchCancel")}
            </Button>
          </div>
        )}
      </div>
    </BoardCard>
  );
}
