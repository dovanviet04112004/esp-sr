"use client";

import { createKumoToastManager } from "@cloudflare/kumo";

import { useFault } from "@/lib/fault";

/** The one toast queue, reachable from query-cache callbacks as well as components. */
export const toasts = createKumoToastManager();

/** onError of a mutation whose open dialog shows the error itself, so no toast repeats it (KEHOACH 10.12). */
export const shownInline = (): void => undefined;

/** Every action ends in one of these two (KEHOACH 10.12).
 *  @param fell what the mutation threw, its api code turned into the sentence via lib/fault; or the sentence itself.
 */
export function useNotify(): { done: (title: string, description?: string) => void; failed: (fell: unknown) => void } {
  const faultOf = useFault();
  return {
    done: (title, description) => void toasts.add({ title, description, variant: "success" }),
    failed: (fell) => void toasts.add({ title: typeof fell === "string" ? fell : faultOf(fell), variant: "error" }),
  };
}
