"use client";

import { useParams } from "next/navigation";

import { JobRecord } from "@/components/jobs/job-record";
import { RecordPage } from "@/components/ui/page";
import { useRouter } from "@/i18n/navigation";

/** One job on its own page, kept for links from notifications and search; the list opens it in place (KEHOACH 10.12). */
export default function JobPage() {
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  return (
    <JobRecord id={id} onOpen={(next) => router.push(`/jobs/${next}`)}>
      {(parts) => <RecordPage parts={parts} />}
    </JobRecord>
  );
}
