"use client";

import { Badge, Button } from "@cloudflare/kumo";
import { MicrophoneIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { useActivities } from "@/components/activities/shared";
import { PHRASE_KEYS, SPEAKER_KEYS, type PhraseCounts, type SampleCounts, type WorkRow } from "@/components/samples/shared";
import { PageHeader } from "@/components/ui/page";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { SAMPLE_KEYS, type Page } from "@/lib/socket";

interface HeadTab {
  href: string;
  label: string;
  count?: number;
  /** Work waiting on a person behind this tab, told in amber in place of the count. */
  waiting?: number;
}

/** The one head the pages of a section share: its title, what the open tab is for, and its tabs across the content with a
 *  number beside each (KEHOACH 10.12). */
function SectionHead({ title, lead, tabs, actions }: { title: string; lead: string; tabs: HeadTab[]; actions?: ReactNode }) {
  const here = usePathname();
  return (
    <PageHeader
      title={title}
      description={lead}
      tab={here}
      tabs={tabs.map((tab) => ({
        value: tab.href,
        label: (
          <span className="inline-flex items-center gap-1.5">
            {tab.label}
            {tab.waiting ? (
              <Badge variant="warning" className="tabular-nums">
                {tab.waiting}
              </Badge>
            ) : tab.count ? (
              <span className="text-kumo-subtle tabular-nums">{tab.count}</span>
            ) : null}
          </span>
        ),
        nativeButton: false,
        render: (props) => <Link {...props} href={tab.href} />,
      }))}
      actions={actions}
    />
  );
}

/** Thu mẫu: the work on the boards, what came of it, what there is to record and who records. */
export function RecordingHead({ lead }: { lead: string }) {
  const t = useTranslations("sections");
  const router = useRouter();
  const works = useQuery({ queryKey: SAMPLE_KEYS.works("open=true&count"), queryFn: () => api<Page<WorkRow>>("/recording/work?open=true&take=1") });
  const samples = useQuery({ queryKey: SAMPLE_KEYS.counts(""), queryFn: () => api<SampleCounts>("/samples/counts") });
  const phrases = useQuery({ queryKey: PHRASE_KEYS.counts, queryFn: () => api<PhraseCounts>("/phrases/counts") });
  const people = useQuery({ queryKey: SPEAKER_KEYS.counts, queryFn: () => api<{ all: number }>("/speakers/counts") });
  return (
    <SectionHead
      title={t("record")}
      lead={lead}
      tabs={[
        { href: "/record", label: t("work"), count: works.data?.total },
        { href: "/samples", label: t("samples"), count: samples.data?.all, waiting: samples.data?.REVIEW },
        { href: "/phrases", label: t("phrases"), count: phrases.data?.toRecord },
        { href: "/speakers", label: t("people"), count: people.data?.all },
      ]}
      actions={
        <Button variant="primary" icon={MicrophoneIcon} onClick={() => router.push("/record/give")}>
          {t("give")}
        </Button>
      }
    />
  );
}

/** Lệnh và giọng: what boards listen for and what they say. */
export function SpeechHead({ lead, actions }: { lead: string; actions?: ReactNode }) {
  const t = useTranslations("sections");
  const sets = useQuery({ queryKey: ["command-sets", "count"], queryFn: () => api<Page<unknown>>("/command-sets?take=1") });
  const works = useActivities();
  return (
    <SectionHead
      title={t("speech")}
      lead={lead}
      tabs={[
        { href: "/command-sets", label: t("sets"), count: sets.data?.total },
        { href: "/activities", label: t("activities"), count: works.data?.rows.length },
        { href: "/voices", label: t("voices"), waiting: works.data?.voice.failed },
      ]}
      actions={actions}
    />
  );
}
