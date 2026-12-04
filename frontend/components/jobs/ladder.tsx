"use client";

import { Button } from "@cloudflare/kumo";
import { useFormatter, useTranslations } from "next-intl";

import type { LadderRow } from "@/components/jobs/progress";
import { cn } from "@/lib/cn";

/** The int8 rows of a PTQ step side by side, each choosable one with its button; the float row is the reference. */
export function LadderTable({ rows, onPick, picking }: { rows: LadderRow[]; onPick?: (row: string) => void; picking?: string | null }) {
  const t = useTranslations("training");
  const format = useFormatter();
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row.figures)))];
  const label = (key: string) => (t.has(`figure_${key}`) ? t(`figure_${key}` as never) : key);
  const shown = (key: string, value: number | string) => {
    if (typeof value === "string") {
      return value;
    }
    if (key.endsWith("_permille")) {
      return `${format.number(value)}‰`;
    }
    if ((key.includes("recall") || key.endsWith("_rate")) && value <= 1) {
      return format.number(value, { style: "percent", maximumFractionDigits: 1 });
    }
    return format.number(value, { maximumFractionDigits: 2 });
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-kumo-hairline text-start text-kumo-subtle">
            <th className="py-2 pe-3 text-start font-medium">{t("ladderRow")}</th>
            {keys.map((key) => (
              <th key={key} className="px-3 py-2 text-end font-medium">
                {label(key)}
              </th>
            ))}
            {onPick ? <th className="py-2 ps-3" /> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.row} className={cn("border-b border-kumo-hairline last:border-0", !row.choosable && "text-kumo-subtle")}>
              <td className="py-2 pe-3 font-mono">{row.choosable ? row.row : t("ladderReference", { row: row.row })}</td>
              {keys.map((key) => (
                <td key={key} className="px-3 py-2 text-end tabular-nums">
                  {row.figures[key] === undefined ? "" : shown(key, row.figures[key])}
                </td>
              ))}
              {onPick ? (
                <td className="py-1 ps-3 text-end">
                  {row.choosable ? (
                    <Button size="sm" variant="secondary" loading={picking === row.row} disabled={!!picking} onClick={() => onPick(row.row)}>
                      {t("ladderPick")}
                    </Button>
                  ) : null}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
