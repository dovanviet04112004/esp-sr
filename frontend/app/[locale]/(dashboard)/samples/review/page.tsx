"use client";

import { useTranslations } from "next-intl";
import { Suspense } from "react";

import { SampleList } from "@/components/samples/sample-list";
import { PageHeader } from "@/components/ui/page";

function ReviewSamples() {
  const t = useTranslations("samples");
  return (
    <>
      <PageHeader title={t("reviewTitle")} description={t("reviewLead")} />
      <SampleList review />
    </>
  );
}

/** Chờ duyệt: the samples whose CER sat between the two thresholds, for a person to hear and decide (KEHOACH 10.8). */
export default function ReviewPage() {
  return (
    <Suspense>
      <ReviewSamples />
    </Suspense>
  );
}
