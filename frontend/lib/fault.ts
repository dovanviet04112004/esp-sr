"use client";

import { useTranslations } from "next-intl";

import type viMessages from "../messages/vi.json";
import { ApiError } from "./api";

type ErrorCode = keyof (typeof viMessages)["errors"];

/** The api's code for what went wrong; a call that never got an answer is the network, not the api. */
export function faultCode(fell: unknown): string {
  if (fell instanceof ApiError) {
    return fell.code;
  }
  return fell instanceof TypeError ? "NETWORK_UNREACHABLE" : "";
}

/** The one place an api code becomes a sentence, in the reader's language (CLAUDE.md 3.1). */
export function useCodeWords(): (code: string) => string {
  const t = useTranslations("errors");
  const common = useTranslations("common");
  return (code) => (t.has(code as ErrorCode) ? t(code as ErrorCode) : common("failed"));
}

export function useFault(): (fell: unknown) => string {
  const words = useCodeWords();
  return (fell) => words(faultCode(fell));
}
