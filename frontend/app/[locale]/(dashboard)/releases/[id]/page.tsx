"use client";

import { useParams } from "next/navigation";

import { ReleaseRecord } from "@/components/releases/release-record";
import { RecordPage } from "@/components/ui/page";

/** One release on its own page, kept for links from a training run, notifications and search; the list opens it in place
 *  (KEHOACH 10.12). */
export default function ReleasePage() {
  const { id } = useParams<{ id: string }>();
  return <ReleaseRecord id={id}>{(parts) => <RecordPage parts={parts} />}</ReleaseRecord>;
}
