import { redirect } from "@/i18n/navigation";

/** The old update-progress address: progress lives on the device list now, so a saved link opens it filtered (KEHOACH 10.10). */
export default async function RolloutsMoved({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  redirect({ href: "/devices?show=update", locale });
}
