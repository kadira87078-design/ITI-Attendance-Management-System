/**
 * Calendar-date helpers.
 *
 * Attendance `date` values are stored as plain `YYYY-MM-DD` strings. All
 * arithmetic is performed in UTC so a server in any timezone produces the same
 * month boundaries. Never derive an attendance date from
 * `new Date(...).toISOString()` without an explicit UTC anchor: that is the
 * source of the off-by-one bug that shifted the last day of a month.
 */

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/** True when value is a real calendar date in `YYYY-MM-DD` form. */
export function isValidDateString(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_REGEX.test(value)) {
    return false;
  }
  const [year, month, day] = value.split("-").map((part) => Number(part));
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

/** Inclusive first/last calendar date of a month. */
export function monthDateRange(year: number, month: number): { start: string; end: string } {
  const start = `${pad(year, 4)}-${pad(month)}-01`;
  // Day 0 of the next month is the last day of this month.
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = `${pad(year, 4)}-${pad(month)}-${pad(lastDay)}`;
  return { start, end };
}

/** Current calendar date in UTC as `YYYY-MM-DD`. */
export function todayUtcKey(): string {
  return new Date().toISOString().slice(0, 10);
}
