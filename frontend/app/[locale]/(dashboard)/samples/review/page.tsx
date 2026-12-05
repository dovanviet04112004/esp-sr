"use client";

import { useTranslations } from "next-intl";
import { Suspense } from "react";

import { SampleList } from "@/components/samples/sample-list";
import { RecordingHead } from "@/components/recording/recording-tabs";

function ReviewSamples() {
  const t = useTranslations("samples");
  return (
    <>
      <RecordingHead lead={t("reviewLead")} />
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
