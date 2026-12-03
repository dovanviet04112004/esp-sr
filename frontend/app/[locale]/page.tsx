import { redirect } from "@/i18n/navigation";

/** A bare locale opens the overview, every role's landing (KEHOACH 10.12). */
export default async function LocaleRoot({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  redirect({ href: "/overview", locale });
}
