"use client";

import { useParams } from "next/navigation";

import { TrainingRun } from "@/components/jobs/training-run";
import { RecordPage } from "@/components/ui/page";
import { useRouter } from "@/i18n/navigation";

/** One training run on its own page, kept for links from notifications and search; the list opens it in place (KEHOACH 10.12). */
export default function TrainingRunPage() {
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  return (
    <TrainingRun id={id} onOpen={(next) => router.push(`/training/${next}`)}>
      {(parts) => <RecordPage parts={parts} />}
    </TrainingRun>
  );
}
