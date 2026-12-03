import { env } from "./env";

/** Text with its marks and đ folded away, lower case, so "cau" finds "Câu" (KEHOACH 10.12). */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
}

const dayParts = new Intl.DateTimeFormat("en-CA", { timeZone: env.NEXT_PUBLIC_APP_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** The app's calendar day an instant falls on, `YYYY-MM-DD`, whatever zone the browser is in. */
function dayOf(at: Date | string | number): string {
  return dayParts.format(new Date(at));
}

type Stamp = { hour: "2-digit"; minute: "2-digit"; second?: "2-digit"; day?: "numeric"; month?: "numeric"; year?: "numeric" };

/** As much of an instant as a live row needs: the clock today, the date on another day, the year in another year. */
export function stampOptions(at: Date | string | number): Stamp {
  const day = dayOf(at);
  const today = dayOf(Date.now());
  const clock = { hour: "2-digit", minute: "2-digit" } as const;
  if (day === today) {
    return clock;
  }
  return day.slice(0, 4) === today.slice(0, 4)
    ? { day: "numeric", month: "numeric", ...clock }
    : { day: "numeric", month: "numeric", year: "numeric", ...clock };
}
