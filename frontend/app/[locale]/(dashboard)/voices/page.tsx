"use client";

import { Banner, LayerCard } from "@cloudflare/kumo";
import { SpeakerHighIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { useActivities, useReplies, useSharedLines, type Activity, type ActivitySlot } from "@/components/activities/shared";
import { VoiceLine } from "@/components/activities/voice-state";
import { Failed } from "@/components/ui/failed";
import { PageHeader } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import type { JournalLineKey } from "@/lib/generated/journal";

function Group({ title, href, children }: { title: string; href?: string; children: ReactNode }) {
  return (
    <LayerCard>
      <LayerCard.Secondary>
        {href ? (
          <Link href={href} className="hover:underline">
            {title}
          </Link>
        ) : (
          title
        )}
      </LayerCard.Secondary>
      <LayerCard.Primary>
        <ul className="-my-2 m-0 flex list-none flex-col p-0">{children}</ul>
      </LayerCard.Primary>
    </LayerCard>
  );
}

/** The lines of one kind of work in the order an entry speaks them. */
function ActivityLines({ activity }: { activity: Activity }) {
  const t = useTranslations("voices");
  const word = (slot: ActivitySlot, action?: number) => (text: string | null) =>
    api(`/activities/${activity.id}/line`, { method: "PUT", json: { slot, text, ...(action === undefined ? {} : { action }) } });
  return (
    <Group title={activity.name} href={`/activities/${activity.id}`}>
      <VoiceLine label={t("slot_OPEN")} line={activity.open} own={activity.sayOpen !== null} save={word("OPEN")} />
      {activity.actions.flatMap((action, at) => [
        <VoiceLine key={`ask-${at}`} label={t(action.kind === "NOTE" ? "slot_NOTE" : "slot_ASK", { at: at + 1 })} line={action.ask} own={action.sayAsk !== null} save={word("ASK", at)} />,
        action.missing ? (
          <VoiceLine key={`missing-${at}`} label={t("slot_MISSING", { at: at + 1 })} line={action.missing} own={action.sayMissing !== null} save={word("MISSING", at)} />
        ) : null,
      ])}
      <VoiceLine label={t("slot_DONE")} line={activity.done} own={activity.sayDone !== null} save={word("DONE")} />
    </Group>
  );
}

/** Every line boards speak, by where it is used: heard, reworded, read anew, given back to the contract (KEHOACH 10.17). */
export default function VoicesPage() {
  const t = useTranslations("voices");
  const activities = useActivities();
  const shared = useSharedLines();
  const replies = useReplies();
  const voice = activities.data?.voice;
  const failed = [activities, shared, replies].find((one) => one.isError);
  const saveShared = (key: JournalLineKey) => (text: string | null) => api("/activities/lines", { method: "PUT", json: { lines: [{ key, text }] } });

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        meta={voice ? <StatePill tone={voice.on ? "good" : "idle"}>{t(voice.on ? "on" : "off")}</StatePill> : undefined}
      />
      {failed ? (
        <Failed onRetry={() => void Promise.all([activities.refetch(), shared.refetch(), replies.refetch()])} error={failed.error} />
      ) : (
        <div className="flex flex-col gap-6">
          {voice && voice.waiting > 0 ? (
            <Banner
              variant={voice.on ? "default" : "alert"}
              icon={<SpeakerHighIcon weight="fill" />}
              title={t(voice.on ? "makingTitle" : "offTitle", { count: voice.waiting })}
              description={t(voice.on ? "makingHint" : "offHint")}
            />
          ) : null}
          {shared.data && activities.data && replies.data ? (
            <div className="grid items-start gap-6 xl:grid-cols-2">
              <Group title={t("shared")}>
                {shared.data.map((line) => (
                  <VoiceLine key={line.key} label={t(`line_${line.key}`)} line={line} own={line.text !== line.original} save={saveShared(line.key)} />
                ))}
              </Group>
              {activities.data.rows.map((activity) => (
                <ActivityLines key={activity.id} activity={activity} />
              ))}
              {replies.data.map((set) => (
                <Group key={set.id} title={t("repliesOf", { name: set.name })} href={`/command-sets/${set.id}`}>
                  {set.lines.map((line) => (
                    <VoiceLine
                      key={line.commandId}
                      label={t("replyTo", { command: line.command })}
                      line={line}
                      own={line.own}
                      save={(text) => api(`/command-sets/${set.id}/reply`, { method: "PUT", json: { commandId: line.commandId, text } })}
                    />
                  ))}
                </Group>
              ))}
            </div>
          ) : (
            <LayerCard>
              <LayerCard.Primary className="flex flex-col gap-4">
                {Array.from({ length: 6 }, (_, at) => (
                  <SkeletonLine key={at} minWidth={30} maxWidth={80} />
                ))}
              </LayerCard.Primary>
            </LayerCard>
          )}
        </div>
      )}
    </>
  );
}
