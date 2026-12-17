// What the cluster map shows for one stored week of one town. It only reads stored scores: a past week
// looks as it did when it was scored.
//
// Privacy: no case count leaves here, and nothing it could be worked out from (no total, no rate, no
// local Moran value). Recent cases are sent as a bin, with fewer than MIN_SHOWN cases as one bin.

import { MAP_PERMUTATIONS, ALPHA, globalMoran, localMoran, untestable } from "../../algorithms/moran";
import type { Db } from "../../db/connection";
import { AppError } from "../../errors";
import { loadNeighbours } from "../../registry/adjacency";
import { listBarangays } from "../../registry/barangays";
import { townProjector } from "../../registry/outlines";
import { PurokLocation, loadPurokLocations } from "../../registry/purokLocations";
import { purokKey, purokLookalikeKey } from "../../registry/puroks";
import { Week, WeekCalendar } from "../../registry/weekCalendar";
import { CLUSTER_MIN_CASES, CLUSTER_WEEKS } from "./cluster";
import { MISSING_WEEK, NO_COUNTS } from "./features";
import { QueueRow, queueFor } from "./score";

/**
 * The smallest count that may be shown (the privacy rules' minimum, default 3). Set MAP_MIN_SHOWN to raise it;
 * a figure below 3 is refused, because it would show small counts.
 */
export function minShownFrom(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.MAP_MIN_SHOWN ?? "").trim();
  if (raw === "") return 3;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 3) throw new Error("MAP_MIN_SHOWN must be a whole number of 3 or more: a lower figure would show small counts.");
  return n;
}
export const MIN_SHOWN = minShownFrom();
/** Cases per 1,000 people over the two latest weeks: "low" under this, "high" from it. */
export const RATE_EDGE = 5;

/**
 * "few": fewer than MIN_SHOWN cases. "some": MIN_SHOWN or more, where the barangay is so small that
 * "low" would mean one exact number, so it is not split. "low" and "high": split at RATE_EDGE.
 */
export type RateBin = "few" | "some" | "low" | "high";

/** What a local Moran result is called: a statistical hot spot (high among high), or higher than its neighbours (high among low). */
export type Standout = "hot_spot" | "higher_than_neighbours";

export interface MapBarangay {
  psgc: string;
  name: string;
  level: number | null;
  cluster: "confirmed" | "possible" | null;
  clusterByTotal: boolean;
  clusterByCount: boolean;
  /** null where the barangay's recent counts are not all known. */
  bin: RateBin | null;
  /** Set where local Moran's I stands out after correcting for testing every barangay. Exploratory; lows are never marked. */
  standsOut: Standout | null;
  /** Why there is no score; empty when there is one. */
  reason: string;
}

export type TownPattern =
  | { testable: true; i: number; expected: number; p: number; similar: boolean }
  | { testable: false; reason: "counts_incomplete" | "no_neighbours" | "no_pattern" };

export interface TownMap {
  problem: "no_scores" | null;
  /** The weeks that have a stored score, newest first. */
  weeks: string[];
  week: Week | null;
  casesTo: Week | null;
  rateBins: { minShown: number; edge: number };
  /** In the order of the priority queue: clusters without a score first, then by score. */
  barangays: MapBarangay[];
  pattern: TownPattern | null;
}

const countsKnown = (r: QueueRow) => r.total !== null && r.reason !== NO_COUNTS && r.reason !== MISSING_WEEK;

/** The whole numbers of cases, from MIN_SHOWN up, that fall in "low" in a barangay of this size. */
function lowCases(population: number): number {
  let n = 0;
  while ((MIN_SHOWN + n) * 1000 < RATE_EDGE * population) n++;
  return n;
}

export function rateBin(total: number, population: number): RateBin {
  if (total < MIN_SHOWN) return "few";
  if (lowCases(population) === 1) return "some"; // "low" would give away the count
  return total * 1000 < RATE_EDGE * population ? "low" : "high";
}

interface Pattern {
  town: TownPattern;
  standsOut: Map<string, Standout>;
}

/** Moran's I of the town's case rates, with only its own barangays as neighbours. */
function patternOf(townPsgc: string, db: Db, rows: QueueRow[]): Pattern {
  const none = (reason: "counts_incomplete" | "no_neighbours" | "no_pattern"): Pattern => ({ town: { testable: false, reason }, standsOut: new Map() });
  const mine = listBarangays(db).filter((b) => b.townPsgc === townPsgc); // in code order, as the reference has it
  const byCode = new Map(rows.map((r) => [r.psgc, r]));
  if (!mine.every((b) => byCode.has(b.psgc) && countsKnown(byCode.get(b.psgc)!))) return none("counts_incomplete");

  const x = mine.map((b) => (byCode.get(b.psgc)!.total! / b.population) * 1000);
  const position = new Map(mine.map((b, i) => [b.psgc, i]));
  const neighbours = loadNeighbours();
  const near = mine.map((b) => (neighbours.get(b.psgc) ?? []).flatMap((n) => position.get(n) ?? []).sort((a, c) => a - c));
  const why = untestable(x, near);
  if (why) return none(why);

  const g = globalMoran(x, near, { permutations: MAP_PERMUTATIONS });
  const local = localMoran(x, near, { permutations: MAP_PERMUTATIONS });
  return {
    town: { testable: true, i: g.i, expected: g.expected, p: g.p, similar: g.p <= ALPHA && g.i > g.expected },
    // every barangay was tested, so the correction counts all of them; only the high ones are named
    standsOut: new Map(local.flatMap((r, i): [string, Standout][] =>
      r.q > ALPHA ? [] : r.quadrant === "High-High" ? [[mine[i].psgc, "hot_spot"]] : r.quadrant === "High-Low" ? [[mine[i].psgc, "higher_than_neighbours"]] : [])),
  };
}

// a stored run never changes, so its pattern is worked out once
const patterns = new WeakMap<Db, Map<number, Pattern>>();

export function townMap(db: Db, townPsgc: string, week = ""): TownMap {
  const weeks = (db.prepare("SELECT DISTINCT decision_week AS week FROM score_run WHERE town_psgc = ? ORDER BY decision_week DESC").all(townPsgc) as { week: string }[]).map((r) => r.week);
  const rateBins = { minShown: MIN_SHOWN, edge: RATE_EDGE };
  if (week && !weeks.includes(week)) throw new AppError(404, "That week has no stored score.");
  const queue = weeks.length ? queueFor(db, townPsgc, week || weeks[0]) : undefined;
  if (!queue) return { problem: "no_scores", weeks, week: null, casesTo: null, rateBins, barangays: [], pattern: null };

  const listedUnscored = queue.notScored.filter((r) => r.cluster || r.possibleTotal !== null);
  const rows = [...listedUnscored, ...queue.ranked, ...queue.notScored.filter((r) => !listedUnscored.includes(r))];
  const byRun = patterns.get(db) ?? patterns.set(db, new Map()).get(db)!;
  const pattern = byRun.get(queue.runId) ?? byRun.set(queue.runId, patternOf(townPsgc, db, rows)).get(queue.runId)!;
  const population = new Map(listBarangays(db).map((b) => [b.psgc, b.population]));
  const calendar = WeekCalendar.load();
  return {
    problem: null,
    weeks,
    week: calendar.week(queue.week),
    casesTo: calendar.week(queue.casesTo),
    rateBins,
    barangays: rows.map((r) => ({
      psgc: r.psgc, name: r.name, level: r.level,
      cluster: r.cluster ? "confirmed" : r.possibleTotal !== null ? "possible" : null,
      clusterByTotal: r.clusterByTotal, clusterByCount: r.clusterByCount,
      // no bin where the counts or the barangay's population are not known: a missing population is never read as 0
      bin: countsKnown(r) && population.get(r.psgc) ? rateBin(r.total!, population.get(r.psgc)!) : null,
      standsOut: pattern.standsOut.get(r.psgc) ?? null,
      reason: r.reason,
    })),
    pattern: pattern.town,
  };
}

/** Something the officer should know about the locations of a barangay's puroks. */
export type PurokNote =
  | { kind: "near_edge"; purok: string; metres: number }
  | { kind: "lookalike"; purok: string; caseName: string }
  | { kind: "locations_file" };

export interface PurokPanel {
  psgc: string;
  name: string;
  /** The stored week, and the two weeks of case counts it used (earlier first). */
  week: Week;
  window: Week[];
  level: number | null;
  cluster: "confirmed" | "possible" | null;
  clusterByTotal: boolean;
  clusterByCount: boolean;
  /** Exact: this panel is the officer's own data, as on the decision page. null where the counts are not all known. */
  total: number | null;
  /** The cases in the window that name no purok. */
  unrecorded: number | null;
  /** Puroks with cases in the window, and those with a recorded approximate location. */
  puroks: { name: string; cases: number; cluster: boolean; location: { x: number; y: number; source: string } | null }[];
  /** Locations accepted only because the outlines are approximate, and location names that look like a case-file purok but differ. */
  notes: PurokNote[];
}

/**
 * The puroks of one barangay for a stored week: their exact cases in the two weeks that week's run used,
 * read from the case files as they are loaded now, and the barangay's stored cluster status.
 */
export function purokPanel(db: Db, townPsgc: string, psgc: string, week = "", locationsFile?: string): PurokPanel {
  const barangay = listBarangays(db).find((b) => b.psgc === psgc && b.townPsgc === townPsgc);
  if (!barangay) throw new AppError(404, "No such barangay.");
  const weeks = (db.prepare("SELECT DISTINCT decision_week AS week FROM score_run WHERE town_psgc = ?").all(townPsgc) as { week: string }[]).map((r) => r.week);
  if (week && !weeks.includes(week)) throw new AppError(404, "That week has no stored score.");
  const queue = weeks.length ? queueFor(db, townPsgc, week) : undefined;
  const row = queue && [...queue.ranked, ...queue.notScored].find((r) => r.psgc === psgc);
  if (!queue || !row) throw new AppError(404, "That week has no stored score.");

  const calendar = WeekCalendar.load();
  const last = calendar.weeks.indexOf(calendar.week(queue.casesTo));
  const window = Array.from({ length: CLUSTER_WEEKS }, (_, i) => calendar.weeks[last - CLUSTER_WEEKS + 1 + i]);
  const found = db.prepare(`SELECT purok, cases FROM current_purok_week WHERE psgc = ? AND week IN (${window.map(() => "?").join()}) ORDER BY week, purok`)
    .all(psgc, ...window.map((w) => w.label)) as { purok: string; cases: number }[];
  const byKey = new Map<string, { name: string; cases: number }>();
  for (const r of found) {
    const have = byKey.get(purokKey(r.purok));
    byKey.set(purokKey(r.purok), { name: have?.name ?? r.purok, cases: (have?.cases ?? 0) + r.cases });
  }
  const notes: PurokNote[] = [];
  // a faulty locations file must not take the whole panel down: the counts show, the markers do not
  let points = new Map<string, PurokLocation>();
  try {
    points = loadPurokLocations(listBarangays(db), locationsFile).get(psgc) ?? new Map();
  } catch (err) {
    console.error("[map] purok_locations.csv is not valid, so no purok markers are shown:", (err as Error).message);
    notes.push({ kind: "locations_file" });
  }
  const fromCases = new Map([...byKey.entries()].map(([key, p]) => [purokLookalikeKey(p.name), p.name]));
  for (const [key, p] of points) {
    if (p.outsideM > 0) notes.push({ kind: "near_edge", purok: p.name, metres: p.outsideM });
    if (byKey.has(key)) continue;
    const alike = fromCases.get(purokLookalikeKey(p.name));
    if (alike) notes.push({ kind: "lookalike", purok: p.name, caseName: alike });
    byKey.set(key, { name: p.name, cases: 0 });
  }
  const project = townProjector(townPsgc);
  const known = countsKnown(row);
  const recorded = [...byKey.values()].reduce((sum, p) => sum + p.cases, 0);
  return {
    psgc, name: barangay.name, week: calendar.week(queue.week), window, level: row.level,
    cluster: row.cluster ? "confirmed" : row.possibleTotal !== null ? "possible" : null,
    clusterByTotal: row.clusterByTotal, clusterByCount: row.clusterByCount,
    total: known ? row.total : null,
    unrecorded: known ? Math.max(0, row.total! - recorded) : null,
    notes,
    puroks: [...byKey.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name, "en", { numeric: true })).map(([key, p]) => {
      const at = points.get(key);
      const [x, y] = at ? project(at.lat, at.lon) : [0, 0];
      return { name: p.name, cases: p.cases, cluster: p.cases >= CLUSTER_MIN_CASES, location: at ? { x, y, source: at.source } : null };
    }),
  };
}
