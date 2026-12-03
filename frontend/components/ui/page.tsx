"use client";

import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/cn";

const PHONE = "(max-width: 47.99rem)";

/** Below the width where the page frame turns into the phone layout (KEHOACH 10.12). */
export function usePhone(): boolean {
  const listen = useCallback((again: () => void) => {
    const query = window.matchMedia(PHONE);
    query.addEventListener("change", again);
    return () => query.removeEventListener("change", again);
  }, []);
  return useSyncExternalStore(
    listen,
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
}

/** A phone's page actions float at the thumb, above the tab bar, and leave room under the content. */
function ThumbActions({ children }: { children: ReactNode }) {
  const [main, setMain] = useState<HTMLElement | null>(null);
  useEffect(() => setMain(document.getElementById("main")), []);
  if (!main) {
    return null;
  }
  return (
    <>
      {createPortal(
        <div
          data-thumb-actions=""
          className="fixed end-4 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-30 flex flex-wrap justify-end gap-2 *:shadow-lg"
        >
          {children}
        </div>,
        document.body,
      )}
      {createPortal(<div aria-hidden className="h-14" />, main)}
    </>
  );
}

interface HeaderProps {
  title: string;
  description?: ReactNode;
  /** Beside the title: a state pill or a count. */
  meta?: ReactNode;
  /** The primary action last, at most one secondary action beside it. */
  actions?: ReactNode;
}

/** Kumo's PageHeader block; on a phone the actions leave the header for the thumb (KEHOACH 10.12). */
export function PageHeader({ title, description, meta, actions }: HeaderProps) {
  const phone = usePhone();
  return (
    <header className="mb-4 flex flex-col gap-2 sm:mb-6 xl:mb-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="m-0 text-2xl font-semibold text-kumo-default sm:text-3xl">{title}</h1>
            {meta}
          </div>
          {description ? (
            <p className="hidden max-w-prose text-lg leading-normal text-pretty text-kumo-subtle md:block">{description}</p>
          ) : null}
        </div>
        {actions && !phone ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
        {actions && phone ? <ThumbActions>{actions}</ThumbActions> : null}
      </div>
    </header>
  );
}

interface LayoutProps {
  children: ReactNode;
  /** The right column: pending work, totals of the filtered set, tools, things to know (KEHOACH 10.12). */
  aside?: ReactNode;
}

/** Kumo's ResourceListPage body: the main column, and from a 1024 px content box Cloudflare's 380 px right column;
 *  narrower, the right column goes under the main one. */
export function PageLayout({ children, aside }: LayoutProps) {
  if (!aside) {
    return <div className="min-w-0">{children}</div>;
  }
  return (
    <div className="@container/page">
      <div className="flex flex-col gap-6 @5xl/page:flex-row @5xl/page:gap-8">
        <div className="min-w-0 grow">{children}</div>
        <div className={cn("flex h-fit w-full shrink-0 flex-col gap-4 @5xl/page:sticky @5xl/page:top-[82px] @5xl/page:w-[380px]")}>
          {aside}
        </div>
      </div>
    </div>
  );
}
