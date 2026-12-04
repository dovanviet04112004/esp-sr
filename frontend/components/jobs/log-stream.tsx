"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { api } from "@/lib/api";

const kReadMs = 2_000;
// Lines kept on screen; older ones leave the top as a long run writes on, as a terminal scrolls them away.
const kLinesKept = 2_000;
const kNearBottomPx = 24;

interface Piece {
  text: string;
  next: number;
  more: boolean;
}

/** A job's log as it is written: read on from where the last read stopped while the job goes, held at the bottom. */
export function LogStream({ jobId, going }: { jobId: string; going: boolean }) {
  const t = useTranslations("jobs");
  const [lines, setLines] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLPreElement>(null);
  const next = useRef(0);
  const stuck = useRef(true);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const piece = await api<Piece>(`/jobs/${jobId}/log?from=${next.current}`);
        if (!live) {
          return;
        }
        setFailed(false);
        next.current = piece.next;
        if (piece.text) {
          setLines((held) => [...held, ...piece.text.split(/(?<=\n)/)].slice(-kLinesKept));
        }
        if (piece.more || going) {
          timer = setTimeout(read, piece.more ? 0 : kReadMs);
        }
      } catch {
        if (live) {
          setFailed(true);
          timer = setTimeout(read, kReadMs);
        }
      }
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [jobId, going]);

  useEffect(() => {
    if (stuck.current && box.current) {
      box.current.scrollTop = box.current.scrollHeight;
    }
  }, [lines]);

  return (
    <div className="flex flex-col gap-2">
      <pre
        ref={box}
        onScroll={(event) => {
          const held = event.currentTarget;
          stuck.current = held.scrollHeight - held.scrollTop - held.clientHeight < kNearBottomPx;
        }}
        className="m-0 max-h-[28rem] min-h-24 overflow-auto rounded-lg bg-kumo-tint p-3 font-mono text-sm leading-relaxed whitespace-pre-wrap break-all"
      >
        {lines.length > 0 ? lines.join("") : <span className="text-kumo-subtle">{going ? t("logWaiting") : t("logEmpty")}</span>}
      </pre>
      {failed ? <p className="m-0 text-sm text-kumo-danger">{t("logFailed")}</p> : null}
    </div>
  );
}
