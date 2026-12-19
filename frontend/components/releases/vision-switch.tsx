"use client";

import { Banner, Button, Checkbox, InputGroup, LayerDialog, Loader } from "@cloudflare/kumo";
import { ArrowsClockwiseIcon, CheckCircleIcon, CircleIcon, MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNow, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { OBJECTS_MAX } from "@/components/activities/activity-form";
import { useClassName } from "@/components/captures/shared";
import { BoardCard } from "@/components/devices/device-cards";
import { Failed } from "@/components/ui/failed";
import { useNotify } from "@/components/ui/notify";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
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

interface Plan {
  releaseId: string;
  version: string;
  classes: { name: string; label: string | null }[];
  pictures: Picture[];
}

type Step = "SET" | "OTA" | "PRUNE" | "DONE" | "CANCELLED";

interface VisionSwitch {
  id: string;
  deviceId: string;
  releaseId: string;
  version: string;
  step: Step;
  picks: Picture[];
  dropped: Picture[];
  createdAt: string;
  updatedAt: string;
}

const keyOf = (one: { activityId: string; position: number }) => `${one.activityId}:${one.position}`;
const folded = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").toLowerCase();

/** Sửa việc rồi đổi: for each picture of the board's set the release's model would leave without an object it knows,
 *  a ticked list of the model's classes; one press adds them, sends the set and offers the image (KEHOACH 10.10). */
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
  const className = useClassName();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [ticked, setTicked] = useState<Record<string, string[]>>({});
  const [search, setSearch] = useState("");
  const plan = useQuery({
    queryKey: ROLLOUT_KEYS.switchPlan(device.deviceId, release.id),
    queryFn: () => api<Plan>(`/rollouts/${device.deviceId}/vision-switch/plan?releaseId=${release.id}`),
  });
  const pictures = plan.data?.pictures ?? [];
  const go = useMutation({
    mutationFn: () =>
      api<VisionSwitch>(`/rollouts/${device.deviceId}/vision-switch`, {
        method: "POST",
        json: { releaseId: release.id, picks: pictures.map((one) => ({ activityId: one.activityId, position: one.position, objects: ticked[keyOf(one)] ?? [] })) },
      }),
    onSuccess: () => {
      notify.done(t("fixStarted"), t("fixStartedLead"));
      void queryClient.invalidateQueries({ queryKey: ROLLOUT_KEYS.all });
      onDone();
    },
    onError: notify.failed,
  });
  const ready = pictures.length > 0 && pictures.every((one) => (ticked[keyOf(one)] ?? []).length > 0);
  const term = folded(search.trim());
  const classes = (plan.data?.classes ?? []).filter((one) => term === "" || folded(`${one.label ?? ""} ${one.name}`).includes(term));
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
        <InputGroup>
          <InputGroup.Addon>
            <MagnifyingGlassIcon />
          </InputGroup.Addon>
          <InputGroup.Input type="search" value={search} placeholder={t("fixSearch")} aria-label={t("fixSearch")} onChange={(event) => setSearch(event.target.value)} />
        </InputGroup>
        {pictures.map((picture) => {
          const mine = ticked[keyOf(picture)] ?? [];
          const full = picture.objects.length + mine.length >= OBJECTS_MAX;
          return (
            <fieldset key={keyOf(picture)} className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1 flex flex-col gap-0.5 p-0">
                <span className="font-medium">{t("fixPicture", { activity: picture.activityName, n: picture.position + 1 })}</span>
                <span className="text-sm text-pretty text-kumo-subtle">{t("fixAsks", { objects: picture.objects.map(className).join(", ") })}</span>
              </legend>
              <div className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-md border border-kumo-line p-2">
                {classes.length === 0 ? <span className="text-sm text-kumo-subtle">{t("fixNoMatch")}</span> : null}
                {classes.map((one) => {
                  const on = mine.includes(one.name);
                  return (
                    <label key={one.name} className="flex min-h-9 cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
                      <Checkbox checked={on} disabled={!on && full} onCheckedChange={() => toggle(picture, one.name)} aria-label={one.label ?? one.name} />
                      <span>
                        {one.label ?? one.name}
                        {one.label ? <span className="ml-1 font-mono text-sm text-kumo-subtle">{one.name}</span> : null}
                      </span>
                    </label>
                  );
                })}
              </div>
              {full ? <span className="text-sm text-kumo-subtle">{t("fixFull", { max: OBJECTS_MAX })}</span> : null}
            </fieldset>
          );
        })}
      </div>
    );
  }

  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("fixTitle", { version: release.version })}</LayerDialog.Title>
        <LayerDialog.Description>{t("fixLead", { board: device.name ?? device.deviceId })}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="max-h-[min(32rem,60dvh)] overflow-y-auto">{body}</div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={go.isPending} disabled={!ready} onClick={() => go.mutate()}>
            {t("fixGo")}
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
          <StepLine state={stateOf("SET")}>{t("switchStepSet", { objects: added.join(", ") })}</StepLine>
          <StepLine state={stateOf("OTA")}>{t("switchStepOta", { version: one.version })}</StepLine>
          <StepLine state={stateOf("PRUNE")}>
            {one.step === "DONE" && dropped.length === 0 ? t("switchKept") : t("switchStepPrune", { objects: dropped.join(", ") || "—" })}
          </StepLine>
        </ol>
        {one.step === "CANCELLED" ? <Banner variant="alert" description={t("switchCancelledLead")} className="text-pretty" /> : null}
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
