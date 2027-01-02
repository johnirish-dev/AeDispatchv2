// Case statistics for one town, worked out the way the provincial health office's posted charts do:
// an alert line (mean + 1 SD) and an epidemic line (mean + 2 SD) from the five years before the
// current one, for each week and for each barangay's yearly total. Only the case files are used; no
// weather, no model and nothing from outside. As on their table, the whole town's SD is the barangays'
// SDs added together (not the SD of the town's yearly totals, which is smaller).

import type { Db } from "../db/connection";
import { listBarangays } from "../registry/barangays";
import { WeekCalendar } from "../registry/weekCalendar";
import { databaseLabel } from "./dataLabel";

export const YEARS_BACK = 5;

export type Status = "above_epidemic" | "above_alert" | "below_alert";

export interface Thresholds {
  mean: number;
  sd: number;
  alert: number;
  epidemic: number;
}

/** Mean and sample standard deviation of the earlier values; null with fewer than two of them. */
export function thresholds(values: number[]): Thresholds | null {
  if (values.length < 2) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1));
  return { mean, sd, alert: mean + sd, epidemic: mean + 2 * sd };
}

export function statusOf(value: number, lines: Thresholds | null): Status | null {
  if (!lines) return null;
  if (value > lines.epidemic) return "above_epidemic";
  return value > lines.alert ? "above_alert" : "below_alert";
}

/** The town's row: its totals, with the barangays' SDs added up, as the province's total row does. */
function townRow(totals: number[], rows: { sd: number | null }[]) {
  const own = thresholds(totals.slice(0, -1));
  if (!own) return { totals, mean: null, sd: null, alert: null, epidemic: null, status: null };
  const sd = rows.reduce((sum, row) => sum + (row.sd ?? 0), 0);
  const lines = { mean: own.mean, sd, alert: own.mean + sd, epidemic: own.mean + 2 * sd };
  return { totals, ...lines, status: statusOf(totals[totals.length - 1], lines) };
}

type CaseRow = { week: string; psgc: string; cases: number };

// Reading the town's rows is the slow part. They only change when a case file is imported (imports are only added), so
// they are kept per database and town, and read again when a new import appears.
const keptRows = new WeakMap<Db, Map<string, { importId: number; rows: CaseRow[] }>>();

function townCaseRows(db: Db, townPsgc: string): CaseRow[] {
  const last = (db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM case_import").get() as { id: number }).id;
  const towns = keptRows.get(db) ?? keptRows.set(db, new Map()).get(db)!;
  const kept = towns.get(townPsgc);
  if (kept?.importId === last) return kept.rows;
  const rows = db.prepare(
    "SELECT c.week, c.psgc, c.cases FROM current_case_week c JOIN barangay b ON b.psgc = c.psgc WHERE b.town_psgc = ?",
  ).all(townPsgc) as CaseRow[];
  towns.set(townPsgc, { importId: last, rows });
  return rows;
}

export function townStatistics(db: Db, townPsgc: string, calendar: WeekCalendar = WeekCalendar.load()) {
  const barangays = listBarangays(db).filter((b) => b.townPsgc === townPsgc);
  const rows = townCaseRows(db, townPsgc);
  const dataLabel = databaseLabel(db) ?? null;
  if (!rows.length) return { dataLabel, year: null };

  let first = rows[0].week;
  let last = first;
  const townWeek = new Map<string, number>();
  const byYear = new Map<string, number>(); // "psgc year"
  for (const r of rows) {
    if (r.week < first) first = r.week;
    if (r.week > last) last = r.week;
    townWeek.set(r.week, (townWeek.get(r.week) ?? 0) + r.cases);
    const key = `${r.psgc} ${r.week.slice(0, 4)}`;
    byYear.set(key, (byYear.get(key) ?? 0) + r.cases);
  }
  const year = Number(last.slice(0, 4));
  // an earlier year counts only if the case files cover all of it, so a part year does not pull the lines down
  const earlier = Array.from({ length: YEARS_BACK }, (_, i) => year - YEARS_BACK + i).filter((y) => first <= `${y}-W01` && last >= `${y}-W52`);
  const weekCount = calendar.weeks.filter((w) => w.label.startsWith(`${year}-`)).length;
  const weekOf = (y: number, n: number) => townWeek.get(`${y}-W${String(n).padStart(2, "0")}`);

  const weeks = Array.from({ length: weekCount }, (_, i) => {
    const n = i + 1;
    const past = earlier.map((y) => weekOf(y, n)).filter((v): v is number => v !== undefined);
    const lines = thresholds(past);
    return {
      week: n,
      cases: weekOf(year, n) ?? null,
      previous: weekOf(year - 1, n) ?? null,
      alert: lines?.alert ?? null,
      epidemic: lines?.epidemic ?? null,
    };
  });

  const summary = (totals: number[]) => {
    const current = totals[totals.length - 1];
    const lines = thresholds(totals.slice(0, -1));
    return { totals, ...(lines ?? { mean: null, sd: null, alert: null, epidemic: null }), status: statusOf(current, lines) };
  };
  const years = [...earlier, year];
  const table = barangays
    .map((b) => ({ psgc: b.psgc, name: b.name, ...summary(years.map((y) => byYear.get(`${b.psgc} ${y}`) ?? 0)) }))
    .sort((a, b) => b.totals[b.totals.length - 1] - a.totals[a.totals.length - 1] || a.name.localeCompare(b.name));
  const totals = years.map((_, i) => table.reduce((sum, row) => sum + row.totals[i], 0));
  const town = townRow(totals, table);

  return { dataLabel, year, casesTo: calendar.week(last), years, earlier, weeks, barangays: table, town };
}
