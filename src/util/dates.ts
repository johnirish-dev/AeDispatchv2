// Date helpers. All dates are plain "YYYY-MM-DD" strings in UTC.
// The week calendar is not defined here: it comes from the provisional calendar table.

const MS_DAY = 86_400_000;

export function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function parseDate(date: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return formatDate(d) === date ? d : null; // rejects 2026-02-31 and the like
}

function mustParse(date: string): Date {
  const d = parseDate(date);
  if (!d) throw new Error(`Invalid date: ${date}`);
  return d;
}

export function isValidDate(date: string): boolean {
  return parseDate(date) !== null;
}

export function todayUtc(now: Date = new Date()): string {
  return formatDate(now);
}

export function addDays(date: string, n: number): string {
  return formatDate(new Date(mustParse(date).getTime() + n * MS_DAY));
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: string, to: string): number {
  return Math.round((mustParse(to).getTime() - mustParse(from).getTime()) / MS_DAY);
}

export function dayOfYear(date: string): number {
  return daysBetween(`${date.slice(0, 4)}-01-01`, date) + 1;
}
