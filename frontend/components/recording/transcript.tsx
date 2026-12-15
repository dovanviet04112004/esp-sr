"use client";

import { Banner, Button, InputArea, LayerDialog } from "@cloudflare/kumo";
import { ArrowsMergeIcon, PencilSimpleIcon, PlayIcon, ScissorsIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { useNotify } from "@/components/ui/notify";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useFault } from "@/lib/fault";
import { LINE_CHARS, LINE_COUNT } from "@/lib/generated/subtitle";
import type { TranscriptPayload } from "@/lib/generated/transcript";
import { clockOf, halvesOf, laidOut } from "@/lib/subtitles";

import { usePlayer } from "./player";

// The sound of a cue heard from its row runs this long past its last word.
const kTailMs = 200;

interface Row {
  id: number;
  text: string;
  startMs: number;
  endMs: number;
}

function tidy(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

/** Sửa phụ đề as a subtitler works (KEHOACH 10.8): a box a cue, its two lines as they show and how many characters each
 *  takes, a cue divided at the caret or joined with the next, its sound heard from its row. Saving sends every cue; the
 *  recording is aligned to them again, or nothing is kept when the words are not what was said. */
export function TranscriptEditor({ transcript, path, onSaved }: { transcript: TranscriptPayload; path: string; onSaved: () => void }) {
  const t = useTranslations("player");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const { playFrom, holdKeys } = usePlayer();
  const list = useRef<HTMLOListElement>(null);
  const nextId = useRef(0);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [focused, setFocused] = useState<number | null>(null);
  const [fault, setFault] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api<TranscriptPayload>(path, { method: "PUT", json: { texts: rows.map((row) => tidy(row.text)) } }),
    onSuccess: () => {
      setOpen(false);
      notify.done(t("saved"));
      onSaved();
    },
    onError: (fell: unknown) => setFault(faultOf(fell)),
  });
  const held = transcript.segments;
  const changed = rows.length !== held.length || rows.some((row, at) => tidy(row.text) !== held[at].text);
  const blank = rows.some((row) => tidy(row.text) === "");

  useEffect(() => {
    holdKeys(open);
    return () => holdKeys(false);
  }, [open, holdKeys]);
  useEffect(() => {
    if (focused !== null) {
      const area = areaOf(focused);
      area?.focus();
      area?.setSelectionRange(0, 0);
      setFocused(null);
    }
  }, [focused]);

  function areaOf(id: number): HTMLTextAreaElement | null | undefined {
    return list.current?.querySelector<HTMLTextAreaElement>(`[data-row="${id}"] textarea`);
  }

  function start(): void {
    setRows(held.map(({ text, startMs, endMs }) => ({ id: nextId.current++, text, startMs, endMs })));
    setFault(null);
    setOpen(true);
  }

  function type(id: number, next: string): void {
    const lines = next.split("\n");
    const text = lines.length > LINE_COUNT ? [lines[0], lines.slice(1).join(" ")].join("\n") : next;
    setRows(rows.map((row) => (row.id === id ? { ...row, text } : row)));
  }

  function divide(at: number): void {
    const row = rows[at];
    const caret = areaOf(row.id)?.selectionStart ?? 0;
    const halves = halvesOf(row.text, caret);
    if (halves) {
      const share = halves[0].length / (halves[0].length + halves[1].length);
      const turnMs = Math.round(row.startMs + (row.endMs - row.startMs) * share);
      const second = { id: nextId.current++, text: halves[1], startMs: turnMs, endMs: row.endMs };
      setRows([...rows.slice(0, at), { ...row, text: halves[0], endMs: turnMs }, second, ...rows.slice(at + 1)]);
      setFocused(second.id);
    }
  }

  function join(at: number): void {
    const [row, next] = [rows[at], rows[at + 1]];
    setRows([...rows.slice(0, at), { ...row, text: laidOut(`${row.text} ${next.text}`), endMs: next.endMs }, ...rows.slice(at + 2)]);
  }

  return (
    <>
      <Button variant="ghost" size="sm" icon={PencilSimpleIcon} onClick={start}>
        {t("edit")}
      </Button>
      <LayerDialog.Root open={open} onOpenChange={setOpen} dismissDisabled={save.isPending}>
        <LayerDialog.Content size="lg" closeLabel={common("close")}>
          <LayerDialog.Title>{t("edit")}</LayerDialog.Title>
          <LayerDialog.Description>{t("editLead", { lines: LINE_COUNT, chars: LINE_CHARS })}</LayerDialog.Description>
          <LayerDialog.Body>
            <div className="flex flex-col gap-3">
              <ol ref={list} className="m-0 flex max-h-[55svh] list-none flex-col gap-2 overflow-y-auto p-0.5">
                {rows.map((row, at) => (
                  <li key={row.id} data-row={row.id} className="flex flex-col gap-1 rounded-lg bg-kumo-tint p-2">
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={PlayIcon}
                        className="tabular-nums"
                        aria-label={t("cueHear", { at: clockOf(row.startMs) })}
                        title={t("cueHear", { at: clockOf(row.startMs) })}
                        onClick={() => playFrom(row.startMs, row.endMs + kTailMs)}
                      >
                        {clockOf(row.startMs)}
                      </Button>
                      <Counts text={row.text} />
                      <span className="ms-auto flex items-center gap-1">
                        <Button variant="ghost" size="sm" icon={ScissorsIcon} title={t("divideHint")} disabled={halvesOf(row.text, 0) === null} onClick={() => divide(at)}>
                          {t("divide")}
                        </Button>
                        <Button variant="ghost" size="sm" icon={ArrowsMergeIcon} title={t("joinHint")} disabled={at + 1 === rows.length} onClick={() => join(at)}>
                          {t("join")}
                        </Button>
                      </span>
                    </div>
                    <InputArea
                      aria-label={t("cueText", { at: clockOf(row.startMs) })}
                      className="w-full leading-relaxed"
                      autoResize
                      minRows={1}
                      maxRows={LINE_COUNT + 2}
                      value={row.text}
                      onValueChange={(next) => type(row.id, next)}
                    />
                  </li>
                ))}
              </ol>
              {fault ? <Banner variant="error" size="sm" icon={<WarningCircleIcon weight="fill" />} title={fault} className="text-pretty" /> : null}
            </div>
          </LayerDialog.Body>
          <LayerDialog.Actions dismissLabel={common("cancel")}>
            <LayerDialog.Actions.Primary loading={save.isPending} disabled={!changed || blank} onClick={() => save.mutate()}>
              {t("save")}
            </LayerDialog.Actions.Primary>
          </LayerDialog.Actions>
        </LayerDialog.Content>
      </LayerDialog.Root>
    </>
  );
}

/** Characters of each line of a cue against what a line holds, red past it. */
function Counts({ text }: { text: string }) {
  const t = useTranslations("player");
  return (
    <span className="flex items-center gap-1.5 text-xs text-kumo-subtle tabular-nums" title={t("countsHint", { chars: LINE_CHARS })}>
      {text.split("\n").map((line, at) => (
        <span key={at} className={cn(line.trim().length > LINE_CHARS && "font-medium text-kumo-danger")}>
          {`${line.trim().length}/${LINE_CHARS}`}
        </span>
      ))}
    </span>
  );
}
