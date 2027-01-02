// The week calendar, read from data/registry/week_calendar.csv (built by model/week_calendar.py).
// PROVISIONAL: Sunday-to-Saturday weeks, as on the provincial health office's charts, until the office confirms them.
// Weeks are always looked up in the table, never computed by formula.

import { isValidDate } from "../util/dates";
import { WEEK_CALENDAR_FILE, readTable } from "./files";

export const CALENDAR_COLUMNS = ["week_label", "week_start", "week_end", "status", "rule"] as const;

export interface Week {
  label: string;
  start: string; // YYYY-MM-DD
  end: string;
  status: string;
}

export class WeekCalendar {
  private readonly byLabel: Map<string, Week>;

  constructor(readonly weeks: readonly Week[]) {
    checkCalendar(weeks);
    this.byLabel = new Map(weeks.map((w) => [w.label, w]));
  }

  static load(file: string = WEEK_CALENDAR_FILE): WeekCalendar {
    return new WeekCalendar(readTable(file, CALENDAR_COLUMNS).map((r) => ({ label: r.week_label, start: r.week_start, end: r.week_end, status: r.status })));
  }

  /** The week a date (YYYY-MM-DD) falls in. Throws for a date outside the table. */
  weekOf(date: string): Week {
    if (!isValidDate(date)) throw new Error(`"${date}" is not a date like 2026-11-19.`);
    // ISO dates compare correctly as text, so a binary search on the start dates works.
    let lo = 0;
    let hi = this.weeks.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const w = this.weeks[mid];
      if (date < w.start) hi = mid - 1;
      else if (date > w.end) lo = mid + 1;
      else return w;
    }
    throw new Error(`${date} is outside the week calendar (${this.weeks[0].start} to ${this.weeks[this.weeks.length - 1].end}).`);
  }

  week(label: string): Week {
    const w = this.byLabel.get(label);
    if (!w) throw new Error(`"${label}" is not a week in the calendar.`);
    return w;
  }
}

const MS_DAY = 86_400_000;
const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / MS_DAY;

/** Throws if the weeks are not one unbroken run of 7-day weeks with unique labels. */
export function checkCalendar(weeks: readonly Week[]): void {
  const problems: string[] = [];
  if (weeks.length === 0) problems.push("the calendar is empty");
  if (new Set(weeks.map((w) => w.label)).size !== weeks.length) problems.push("a week label appears twice");
  for (const w of weeks) {
    if (!isValidDate(w.start) || !isValidDate(w.end)) problems.push(`${w.label} has a date that is not valid`);
    else if (day(w.end) - day(w.start) !== 6) problems.push(`${w.label} is not 7 days long`);
  }
  for (let i = 1; i < weeks.length; i++) {
    if (day(weeks[i].start) !== day(weeks[i - 1].end) + 1) problems.push(`gap or overlap between ${weeks[i - 1].label} and ${weeks[i].label}`);
  }
  if (problems.length > 0) throw new Error(`The week calendar is broken: ${problems.slice(0, 10).join("; ")}`);
}
