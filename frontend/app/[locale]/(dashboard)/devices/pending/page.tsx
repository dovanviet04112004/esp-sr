"use client";

import { useEffect } from "react";

import { useRouter } from "@/i18n/navigation";

/** Waiting boards are a filter of the device list now (KEHOACH 10.12); an old link lands there. */
export default function PendingDevicesPage() {
  const router = useRouter();
  useEffect(() => router.replace("/devices?show=pending"), [router]);
  return null;
}
