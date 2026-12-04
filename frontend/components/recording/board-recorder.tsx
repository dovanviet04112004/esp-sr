"use client";

import { Banner, Button, Meter } from "@cloudflare/kumo";
import { MicrophoneIcon, WarningCircleIcon, WifiSlashIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import type { BoardTakeRow, SessionDevice, SessionSlot } from "@/components/samples/shared";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { SAMPLE_KEYS } from "@/lib/socket";

// The clock of a running take moves this often.
const kTickMs = 250;
const kMsPerS = 1000;
const kPercent = 100;

/** Whether a take still runs as now reads: ASKED and not past the time the api allows it. */
export function takeRunning(take: BoardTakeRow | null, nowMs: number): boolean {
  return take !== null && take.state === "ASKED" && nowMs <= Date.parse(take.expiresAt);
}

function useTicking(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), kTickMs);
    return () => clearInterval(timer);
  }, [on]);
  return on ? now : Date.now();
}

/** The Thu button of a session recorded through a board (KEHOACH 10.7): RECORD_SAMPLE goes down, the board beeps twice
 *  and records until the reader stops; the page counts the seconds and waits for the sample over the socket. */
export function BoardRecorder({ sessionId, slot, device, take }: { sessionId: string; slot: SessionSlot; device: SessionDevice; take: BoardTakeRow | null }) {
  const t = useTranslations("record");
  const faultOf = useFault();
  const cache = useQueryClient();
  const [pressed, setPressed] = useState(false);
  const now = useTicking(take?.state === "ASKED" || pressed);
  const running = takeRunning(take, now);
  const ask = useMutation({
    mutationFn: () => api<BoardTakeRow>(`/recording/sessions/${sessionId}/board-takes`, { method: "POST", json: { phraseId: slot.phraseId, style: slot.style, take: slot.take } }),
    onMutate: () => setPressed(true),
    onSettled: () => {
      setPressed(false);
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.session(sessionId) });
    },
  });
  const ofSlot = take !== null && take.phraseId === slot.phraseId && take.style === slot.style && take.take === slot.take;
  // An ASKED the api still holds reads as missed here once its time is past, without waiting for a reread.
  const failed = !take || !ofSlot || running || take.state === "RECORDED" ? null : take.state === "FAILED" ? (take.reason ?? "OTHER") : "MISSED";
  const elapsedS = take && running ? Math.max(0, (now - Date.parse(take.askedAt)) / kMsPerS) : 0;
  const recording = running && take !== null && elapsedS < take.seconds;
  const reasonOf = (code: string) => (t.has(`boardReason_${code}` as never) ? t(`boardReason_${code}` as never) : t("boardReasonOther", { code }));

  return (
    <div className="flex w-full flex-col items-center gap-3">
      {!device.online ? (
        <Banner
          variant="alert"
          className="w-full text-start"
          icon={<WifiSlashIcon weight="fill" />}
          title={t("boardOffline")}
          description={t("boardOfflineHint")}
        />
      ) : null}
      {failed && !ask.isPending ? (
        <Banner variant="error" className="w-full text-start" icon={<WarningCircleIcon weight="fill" />} title={t("boardFailed")} description={reasonOf(failed)} />
      ) : null}
      <Button
        variant="primary"
        icon={MicrophoneIcon}
        loading={ask.isPending || running}
        disabled={!device.online || running}
        className="h-16 min-w-44 rounded-full text-lg"
        onClick={() => ask.mutate()}
      >
        {running ? (recording ? t("boardRecording") : t("boardSending")) : failed ? t("boardAgain") : t("start")}
      </Button>
      <div className="flex w-full max-w-md flex-col gap-1">
        {running && take ? (
          recording ? (
            <Meter
              label={t("boardListening")}
              value={Math.min(kPercent, (elapsedS / take.seconds) * kPercent)}
              customValue={t("boardClock", { seconds: elapsedS.toFixed(0), most: take.seconds })}
            />
          ) : (
            <Meter label={t("boardWaiting")} value={kPercent} showValue={false} />
          )
        ) : (
          <span className="text-center text-sm text-pretty text-kumo-subtle">{t("boardReady")}</span>
        )}
      </div>
      {ask.isError ? <p className="m-0 max-w-sm text-center text-sm text-pretty text-kumo-danger">{faultOf(ask.error)}</p> : null}
    </div>
  );
}
