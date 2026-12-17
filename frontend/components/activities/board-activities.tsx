"use client";

import { Button, DropdownMenu } from "@cloudflare/kumo";
import { CameraIcon, CaretDownIcon, MicrophoneIcon, PlayIcon } from "@phosphor-icons/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { useNotify } from "@/components/ui/notify";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import type { DeviceDetail } from "@/lib/socket";

import { ACTIVITY_KEYS, type BoardActivities as Held } from "./shared";

// While the board is still fetching clips its count moves with every heartbeat.
const kClipsPollMs = 15_000;

function useOnBoard(deviceId: string) {
  return useQuery({
    queryKey: ACTIVITY_KEYS.onBoard(deviceId),
    queryFn: () => api<Held>(`/devices/${deviceId}/activities`),
    refetchInterval: (query) => {
      const clips = query.state.data?.clips;
      return clips && clips.held < clips.wanted ? kClipsPollMs : false;
    },
  });
}

/** What a board that guides work listens for: the phrase and the actions of each, what its model cannot see, and how much of
 *  its voice it holds (KEHOACH 10.17). */
export function BoardActivities({ device }: { device: DeviceDetail }) {
  const t = useTranslations("activities");
  const held = useOnBoard(device.deviceId);
  if (!held.data) {
    return <SkeletonLine minWidth={40} maxWidth={80} />;
  }
  const { rows, unknown, clips } = held.data;
  return (
    <div className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col p-0">
        {rows.map((one) => (
          <li key={one.key} className="flex items-center justify-between gap-3 border-b border-kumo-hairline py-2 last:border-0">
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{one.name}</span>
              <span className="text-sm text-kumo-subtle">{t("saying", { phrase: one.phrase })}</span>
            </span>
            <span className="flex shrink-0 gap-1 text-kumo-subtle">
              {one.actions.map((kind, at) =>
                kind === "PHOTO" ? <CameraIcon key={at} size={18} aria-label={t("actionPHOTO")} /> : <MicrophoneIcon key={at} size={18} aria-label={t("actionNOTE")} />,
              )}
            </span>
          </li>
        ))}
      </ul>
      {unknown.length > 0 ? <p className="m-0 text-sm text-pretty text-kumo-danger">{t("boardUnknown", { objects: unknown.join(", ") })}</p> : null}
      {clips ? (
        <p className="m-0 text-sm text-kumo-subtle tabular-nums">{clips.held < clips.wanted ? t("clipsComing", { held: clips.held, wanted: clips.wanted }) : t("clipsAll", { count: clips.wanted })}</p>
      ) : null}
    </div>
  );
}

/** One button that lists the kinds of work on the board and begins the one picked, as its phrase would (KEHOACH 3.22). */
export function StartActivities({ device }: { device: DeviceDetail }) {
  const t = useTranslations("activities");
  const notify = useNotify();
  const held = useOnBoard(device.deviceId);
  const start = useMutation({
    mutationFn: ({ key }: { key: string; name: string }) => api(`/devices/${device.deviceId}/activities/start`, { method: "POST", json: { key } }),
    onSuccess: (_sent, { name }) => notify.done(t("started", { name }), t("startedHint")),
    onError: notify.failed,
  });
  return (
    <div className="flex flex-col gap-2">
      <DropdownMenu>
        <DropdownMenu.Trigger
          render={
            <Button variant="secondary" icon={PlayIcon} className="w-full justify-start" disabled={!device.online || device.setState !== "RUNNING" || !held.data} loading={start.isPending}>
              {t("start")}
              <CaretDownIcon size={16} className="ms-auto text-kumo-subtle" aria-hidden />
            </Button>
          }
        />
        <DropdownMenu.Content align="start">
          {(held.data?.rows ?? []).map(({ key, name }) => (
            <DropdownMenu.Item key={key} onClick={() => start.mutate({ key, name })}>
              {name}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu>
      {device.online && device.setState === "SENT" ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("startWaiting")}</p> : null}
    </div>
  );
}
