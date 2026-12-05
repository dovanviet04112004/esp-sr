"use client";

import { Badge, Button, type TabsItem } from "@cloudflare/kumo";
import { MicrophoneIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { SPEAKER_KEYS, type SampleCounts, type WorkRow } from "@/components/samples/shared";
import { PageHeader } from "@/components/ui/page";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { SAMPLE_KEYS, type Page } from "@/lib/socket";

const TABS = [
  { href: "/record", key: "work" },
  { href: "/samples/review", key: "review" },
  { href: "/samples", key: "all" },
  { href: "/speakers", key: "people" },
] as const;

/** The head of every Thu mẫu page: the section's title, this tab's line, Giao thu, and the four tabs as underline tabs
 *  across the content with a number beside each, Chờ duyệt amber while samples wait (KEHOACH 10.12). */
export function RecordingHead({ lead, actions }: { lead: string; actions?: ReactNode }) {
  const t = useTranslations("recordingTabs");
  const router = useRouter();
  const here = usePathname();
  const works = useQuery({ queryKey: SAMPLE_KEYS.works("open=true&count"), queryFn: () => api<Page<WorkRow>>("/recording/work?open=true&take=1") });
  const samples = useQuery({ queryKey: SAMPLE_KEYS.counts(""), queryFn: () => api<SampleCounts>("/samples/counts") });
  const people = useQuery({ queryKey: SPEAKER_KEYS.counts, queryFn: () => api<{ all: number }>("/speakers/counts") });
  const numbers: Record<(typeof TABS)[number]["key"], number | undefined> = {
    work: works.data?.total,
    review: samples.data?.REVIEW,
    all: samples.data?.all,
    people: people.data?.all,
  };
  const tabs: TabsItem[] = TABS.map((tab) => {
    const value = numbers[tab.key];
    return {
      value: tab.href,
      label: (
        <span className="inline-flex items-center gap-1.5">
          {t(tab.key)}
          {value === undefined || value === 0 ? null : tab.key === "review" ? (
            <Badge variant="warning" className="tabular-nums">
              {value}
            </Badge>
          ) : (
            <span className="text-kumo-subtle tabular-nums">{value}</span>
          )}
        </span>
      ),
      nativeButton: false,
      render: (props) => <Link {...props} href={tab.href} />,
    };
  });
  return (
    <PageHeader
      title={t("title")}
      description={lead}
      tabs={tabs}
      tab={here}
      actions={
        <>
          {actions}
          <Button variant="primary" icon={MicrophoneIcon} onClick={() => router.push("/record/give")}>
            {t("give")}
          </Button>
        </>
      }
    />
  );
}
