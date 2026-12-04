"use client";

import { Button, cn } from "@cloudflare/kumo";
import { MicrophoneIcon, StopIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { MicrophoneError, startTake, type Take } from "./wav";

// The meter and the clock move this often while a take runs.
const kTickMs = 100;
const kPercent = 100;

/** The Thu and Xong button of a recording session (KEHOACH 10.7): a take with a level meter and a clock, stopped by a
 *  press or at maxSeconds, then handed over as a WAV. */
export function Recorder({ maxSeconds, disabled, onTake }: { maxSeconds: number; disabled?: boolean; onTake: (wav: Blob) => void }) {
  const t = useTranslations("record");
  const take = useRef<Take | null>(null);
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [level, setLevel] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [fault, setFault] = useState<string | null>(null);

  useEffect(() => () => take.current?.cancel(), []);

  useEffect(() => {
    if (!running) {
      return;
    }
    const timer = setInterval(() => {
      const held = take.current;
      if (!held) {
        return;
      }
      setLevel(held.level());
      setSeconds(held.seconds());
      if (held.seconds() >= maxSeconds) {
        void finish();
      }
    }, kTickMs);
    return () => clearInterval(timer);
  });

  async function begin(): Promise<void> {
    setFault(null);
    setStarting(true);
    try {
      take.current = await startTake();
      setSeconds(0);
      setRunning(true);
    } catch (fell) {
      setFault(t(`mic_${fell instanceof MicrophoneError ? fell.code : "DENIED"}`));
    } finally {
      setStarting(false);
    }
  }

  async function finish(): Promise<void> {
    const held = take.current;
    take.current = null;
    setRunning(false);
    setLevel(0);
    if (held) {
      onTake(await held.stop());
    }
  }

  return (
    <div className="flex flex-col items-center gap-3">
      <Button
        variant={running ? "secondary-destructive" : "primary"}
        icon={running ? StopIcon : MicrophoneIcon}
        loading={starting}
        disabled={disabled && !running}
        className="h-16 min-w-44 rounded-full text-lg"
        onClick={() => void (running ? finish() : begin())}
      >
        {running ? t("stop") : t("start")}
      </Button>
      <div className="flex w-full max-w-xs flex-col gap-1" aria-hidden={!running}>
        <div className="h-2 overflow-hidden rounded-full bg-kumo-tint">
          <div className={cn("h-full rounded-full bg-kumo-success transition-[width] duration-100")} style={{ width: `${Math.round(level * kPercent)}%` }} />
        </div>
        <span className="text-center text-sm text-kumo-subtle tabular-nums">{running ? t("clock", { seconds: seconds.toFixed(1), most: maxSeconds }) : t("ready", { most: maxSeconds })}</span>
      </div>
      {fault ? <p className="m-0 max-w-sm text-center text-sm text-pretty text-kumo-danger">{fault}</p> : null}
    </div>
  );
}
