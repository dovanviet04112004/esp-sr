import { env } from "./env";

/** Text with its marks and đ folded away, lower case, so "cau" finds "Câu" (KEHOACH 10.12). */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
}

// The api's rule for an import's name, which is its folder raw/import/<name>/ on a training machine (KEHOACH 10.9).
export const IMPORT_NAME = /^[a-z0-9_]{2,40}$/;
const IMPORT_NAME_MAX = 40;

/** A text made into a name IMPORT_NAME takes: no marks, lower case, words joined by underscores. */
export function importNameOf(text: string): string {
  return fold(text.replace(/\.zip$/i, ""))
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, IMPORT_NAME_MAX);
}

const dayParts = new Intl.DateTimeFormat("en-CA", { timeZone: env.NEXT_PUBLIC_APP_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** The app's calendar day an instant falls on, `YYYY-MM-DD`, whatever zone the browser is in. */
export function dayOf(at: Date | string | number): string {
  return dayParts.format(new Date(at));
}

export function todayIso(): string {
  return dayOf(Date.now());
}

/** A `YYYY-MM-DD` day as an instant no zone moves onto the day before or after: noon UTC. */
export function dayOnly(iso: string): Date {
  const [year = 1970, month = 1, day = 1] = iso.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12));
}

type Stamp = { hour: "2-digit"; minute: "2-digit"; second?: "2-digit"; day?: "numeric"; month?: "numeric"; year?: "numeric" };

/** As much of an instant as a live row needs: the clock today, the date on another day, the year in another year. */
export function stampOptions(at: Date | string | number): Stamp {
  const day = dayOf(at);
  const today = todayIso();
  const clock = { hour: "2-digit", minute: "2-digit" } as const;
  if (day === today) {
    return clock;
  }
  return day.slice(0, 4) === today.slice(0, 4)
    ? { day: "numeric", month: "numeric", ...clock }
    : { day: "numeric", month: "numeric", year: "numeric", ...clock };
}

/** A phone as people read it: a 10-digit Vietnamese mobile as 0912 345 678, anything else as stored. */
export function phoneShown(phone: string): string {
  return /^0[0-9]{9}$/.test(phone) ? `${phone.slice(0, 4)} ${phone.slice(4, 7)} ${phone.slice(7)}` : phone;
}

/** How to reach a person: their email, else their phone (KEHOACH 10.14). */
export function reachOf(person: { email: string | null; phone?: string | null }): string {
  return person.email ?? (person.phone ? phoneShown(person.phone) : "");
}

/** Every sign-in name a person has, for staff who see them all. */
export function namesOf(person: { email: string | null; phone: string | null }): string {
  return [person.email, person.phone ? phoneShown(person.phone) : null].filter(Boolean).join(" · ");
}
