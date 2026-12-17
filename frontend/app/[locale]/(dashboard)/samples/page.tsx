"use client";

import { useTranslations } from "next-intl";
import { Suspense } from "react";

import { RecordingHead } from "@/components/nav/section-head";
import { SampleList } from "@/components/samples/sample-list";

function Samples() {
  const t = useTranslations("samples");
  return (
    <>
      <RecordingHead lead={t("lead")} />
      <SampleList />
    </>
  );
}

/** Mẫu: every sample, searched and filtered, heard in place, decided one or many at a time; those the machine was not sure
 *  of are one choice of the filter (KEHOACH 10.8, 10.12). */
export default function SamplesPage() {
  return (
    <Suspense>
      <Samples />
    </Suspense>
  );
}
