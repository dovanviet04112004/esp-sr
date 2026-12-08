import { hasLocale, NextIntlClientProvider } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import "../globals.css";
import { Providers } from "../providers";
import { routing, type Locale } from "@/i18n/routing";
import { isSidebarOpen, kLangScript, kModeScript, kRoleCookie, kSidebarCookie } from "@/lib/theme";

const sans = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });

interface LocaleParams {
  params: Promise<{ locale: string }>;
}

// The segment is a catch-all, so /robots933456.txt arrives here as a locale.
function known(locale: string): Locale {
  return hasLocale(routing.locales, locale) ? locale : routing.defaultLocale;
}

// env(safe-area-inset-*) stays zero unless the page claims the rounded corners.
export const viewport: Viewport = {
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
};

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({ params }: LocaleParams): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale: known(locale), namespace: "app" });
  // No title: metadata replaces it on every page move, so the tab name renders where the page is known.
  return {
    description: t("description"),
    icons: { icon: "/favicon.ico", apple: "/apple-touch-icon.png" },
    manifest: "/manifest.webmanifest",
    appleWebApp: { capable: true, title: t("name"), statusBarStyle: "default" },
  };
}

export default async function LocaleLayout({ children, params }: LocaleParams & { children: ReactNode }) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }
  setRequestLocale(locale);
  const jar = await cookies();
  const sidebarOpen = isSidebarOpen(jar.get(kSidebarCookie)?.value);
  // proxy.ts names this request's nonce; the page's policy runs no inline script without it (KEHOACH 10.14).
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // data-mode belongs to lib/theme.ts alone, and extensions reach html and body first (KEHOACH 9.12).
  return (
    <html lang={locale} className={sans.variable} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: kLangScript }} suppressHydrationWarning />
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: kModeScript }} suppressHydrationWarning />
      </head>
      <body className="min-h-svh font-sans text-base antialiased" suppressHydrationWarning>
        <NextIntlClientProvider>
          <Providers sidebarOpen={sidebarOpen} roleSeed={jar.get(kRoleCookie)?.value}>
            {children}
          </Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
