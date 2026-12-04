"use client";

import { useTranslations } from "next-intl";
import { Suspense } from "react";

import { SampleList } from "@/components/samples/sample-list";
import { PageHeader } from "@/components/ui/page";

function AllSamples() {
  const t = useTranslations("samples");
  return (
    <>
      <PageHeader title={t("allTitle")} description={t("allLead")} />
      <SampleList review={false} />
    </>
  );
}

/** Tất cả mẫu: every sample, searched and filtered, heard in place, decided one or many at a time (KEHOACH 10.12). */
export default function SamplesPage() {
  return (
    <Suspense>
      <AllSamples />
    </Suspense>
  );
}
