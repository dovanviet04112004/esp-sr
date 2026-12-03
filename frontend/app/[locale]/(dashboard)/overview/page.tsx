"use client";

import { Empty } from "@cloudflare/kumo";
import { CpuIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";

import { PageHeader, PageLayout } from "@/components/ui/page";

/** The landing of every role: online boards, samples to review, running jobs, open rollouts (KEHOACH 10.12). */
export default function OverviewPage() {
  const t = useTranslations("overview");
  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <PageLayout>
        <Empty icon={<CpuIcon size={32} className="text-kumo-inactive" />} title={t("emptyTitle")} description={t("emptyLead")} />
      </PageLayout>
    </>
  );
}
