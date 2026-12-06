"use client";

import { Banner, Empty, LayerCard, LinkButton } from "@cloudflare/kumo";
import { FileDashedIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";

import { ApiError } from "@/lib/api";

const kNotFound = 404;

/** Whether a read failed because the record is not there, or not within the reader's scope. */
export function isGone(error: unknown): boolean {
  return error instanceof ApiError && error.status === kNotFound;
}

/** A record the api does not have, or keeps out of the reader's scope: retrying never helps, so the way back is offered. */
export function Gone({ back }: { back?: { href: string; label: string } }) {
  const t = useTranslations("common");
  return (
    <LayerCard className="p-0">
      <Empty
        icon={<FileDashedIcon size={40} className="text-kumo-inactive" />}
        title={t("goneTitle")}
        description={t("goneHint")}
        contents={
          back ? (
            <LinkButton href={back.href} variant="secondary">
              {back.label}
            </LinkButton>
          ) : undefined
        }
        className="py-12"
      />
    </LayerCard>
  );
}

/** A read that failed says what to do about it, in the section that failed, and the rest of the page stays.
 *  @param error what the read threw; a 404 is a record that is not there, shown as Gone
 */
export function Failed({ onRetry, error, back }: { onRetry?: () => void; error?: unknown; back?: { href: string; label: string } }) {
  const t = useTranslations("common");
  if (isGone(error)) {
    return <Gone back={back} />;
  }
  return (
    <Banner
      variant="error"
      icon={<WarningCircleIcon weight="fill" />}
      title={t("failed")}
      description={t("failedHint")}
      action={onRetry ? <Banner.Action onClick={onRetry}>{t("retry")}</Banner.Action> : undefined}
    />
  );
}
