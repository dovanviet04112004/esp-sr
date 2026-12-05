"use client";

import { useParams } from "next/navigation";

import { DatasetRecord } from "@/components/datasets/dataset-record";
import { RecordPage } from "@/components/ui/page";

/** One dataset version on its own page, kept for links from notifications and search; the list opens it in place
 *  (KEHOACH 10.12). */
export default function DatasetPage() {
  const { id } = useParams<{ id: string }>();
  return <DatasetRecord id={id}>{(parts) => <RecordPage parts={parts} />}</DatasetRecord>;
}
