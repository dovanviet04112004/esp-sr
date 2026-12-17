"use client";

import { Banner, Button } from "@cloudflare/kumo";
import { PlusIcon, SpeakerHighIcon } from "@phosphor-icons/react";
import { useFormatter, useTranslations } from "next-intl";

import { linesOf, useActionWords, useActivities, waits, type Activity } from "@/components/activities/shared";
import { DataTable, type Column } from "@/components/tables/data-table";
import { PageHeader } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { Link, useRouter } from "@/i18n/navigation";

/** Whether every line of a kind of work has its voice, in one mark. */
function VoiceMark({ row }: { row: Activity }) {
  const t = useTranslations("activities");
  const lines = linesOf(row);
  const failed = lines.filter((line) => line?.voice.state === "FAILED").length;
  if (failed > 0) {
    return <StatePill tone="bad">{t("voiceFailed", { count: failed })}</StatePill>;
  }
  return waits(lines) ? <StatePill tone="waiting">{t("voiceWaiting")}</StatePill> : <StatePill tone="good">{t("voiceReady")}</StatePill>;
}

/** The kinds of work staff keep, each with the actions a board leads through and the sets that take it there (KEHOACH 10.17). */
export default function ActivitiesPage() {
  const t = useTranslations("activities");
  const voices = useTranslations("voices");
  const format = useFormatter();
  const router = useRouter();
  const words = useActionWords();
  const held = useActivities();
  const voice = held.data?.voice;

  const columns: Column<Activity>[] = [
    {
      id: "name",
      header: t("name"),
      priority: 1,
      card: (row) => row.name,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{row.name}</span>
          <span className="truncate text-sm text-kumo-subtle">{t("saying", { phrase: row.phrase })}</span>
        </span>
      ),
    },
    {
      id: "actions",
      header: t("actionsTitle"),
      priority: 1,
      cell: (row) => (
        <ol className="m-0 flex list-none flex-col gap-0.5 p-0">
          {row.actions.map((action, at) => (
            <li key={at} className="text-pretty">{`${at + 1}. ${words(action)}`}</li>
          ))}
        </ol>
      ),
    },
    {
      id: "sets",
      header: t("setsColumn"),
      priority: 2,
      cell: (row) =>
        row.sets.length > 0 ? row.sets.map((one) => one.name).join(", ") : <span className="text-kumo-subtle">{t("setsColumnNone")}</span>,
    },
    { id: "voice", header: t("voiceColumn"), priority: 2, cell: (row) => <VoiceMark row={row} /> },
    { id: "entries", header: t("entriesColumn"), priority: 3, numeric: true, cell: (row) => format.number(row.entries) },
  ];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <Button variant="primary" icon={PlusIcon} onClick={() => router.push("/activities/new")}>
            {t("add")}
          </Button>
        }
      />
      <div className="flex flex-col gap-4">
        {voice && voice.waiting > 0 && !voice.on ? (
          <Banner
            variant="alert"
            icon={<SpeakerHighIcon weight="fill" />}
            title={voices("offTitle", { count: voice.waiting })}
            description={
              <Link href="/voices" className="text-kumo-link hover:underline">
                {voices("see")}
              </Link>
            }
          />
        ) : null}
        <DataTable
          id="activities"
          columns={columns}
          rows={held.data?.rows}
          keyOf={(row) => row.id}
          pending={held.isPending}
          failed={held.isError}
          onRetry={() => void held.refetch()}
          empty={t("empty")}
          emptyHint={t("emptyHint")}
          cardLead="name"
          rowHref={(row) => `/activities/${row.id}`}
        />
      </div>
    </>
  );
}
