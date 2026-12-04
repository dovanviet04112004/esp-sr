const MS_PER_MINUTE = 60_000;

function offsetMinutes(at: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(at);
  const read = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(read("year"), read("month") - 1, read("day"), read("hour") % 24, read("minute"), read("second"));
  return (asUtc - at.getTime()) / MS_PER_MINUTE;
}

// Guess the offset, then correct once: exact without a timezone library.
function startOfLocalDay(day: string, zone: string): Date {
  const naive = new Date(`${day}T00:00:00.000Z`);
  const guess = new Date(naive.getTime() - offsetMinutes(naive, zone) * MS_PER_MINUTE);
  return new Date(naive.getTime() - offsetMinutes(guess, zone) * MS_PER_MINUTE);
}

function nextDay(day: string): string {
  const at = new Date(`${day}T00:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() + 1);
  return at.toISOString().slice(0, 10);
}

/** The UTC instants bounding one calendar day of `zone`: the server clock is UTC, a day in a filter is not (KEHOACH 10.12).
 *  @param day `YYYY-MM-DD` */
export function dayWindow(day: string, zone: string): { from: Date; to: Date } {
  return { from: startOfLocalDay(day, zone), to: startOfLocalDay(nextDay(day), zone) };
}
