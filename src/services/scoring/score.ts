// Scores one town for one decision week from what the database holds, stores the run with its
// inputs, and builds the queue from a stored run. Earlier runs are never changed.

import type { Db } from "../../db/connection";
import { AppError } from "../../errors";
import { MaxHeap } from "../../algorithms/maxHeap";
import { loadNeighbours } from "../../registry/adjacency";
import { listBarangays } from "../../registry/barangays";
import { loadPurokCounts } from "../../registry/puroks";
import { WeekCalendar } from "../../registry/weekCalendar";
import { activeModel, ActiveModel } from "../modelInstall";
import { StoredWeather, loadStoredWeather, townWeather } from "../weather/daily";
import { manilaToday } from "../weather/update";
import { addPurokCases, clusterStatus } from "./cluster";
import { FeatureInput, WEATHER_DELAY, featuresAt, weatherFeatures } from "./features";
import { levelOf, probability, tier1Level } from "./predict";

export interface ScoreOptions {
  /** A week label; default: the last case week plus the delay, never past the current week. */
  week?: string;
  now?: Date;
  stored?: StoredWeather;
  /** Registered purok counts; default: data/registry/barangay_puroks.csv. */
  purokCounts?: Map<string, number>;
}

export type ScoreResult =
  | { status: "scored" | "unchanged"; runId: number; week: string; casesTo: string }
  | {
      status: "waiting_for_weather"; week: string; casesTo: string; weatherTo: string; needs: string;
      /** Confirmed first, then possible; within each, most cases first (there is no score to order them by). */
      clusters: { psgc: string; confirmed: boolean; count: number; total: number; byCount: boolean }[];
    };

interface CaseData {
  cases: Map<string, Map<number, number>>;
  puroks: Map<string, Map<string, Map<number, number>>>;
  importOf: Map<string, Set<number>>;
}

// Reading every case row of every town is the slowest step of a page, and the rows only change when a case file is
// imported (imports are only added, never changed). So the loaded data is kept per database and rebuilt when a new
// import appears or the week calendar changes. Nothing that uses it changes it.
const loadedCases = new WeakMap<Db, { key: string; data: CaseData }>();

function loadCases(db: Db, calendar: WeekCalendar): CaseData {
  const last = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM case_import").get() as { id: number };
  const key = `${last.id}|${calendar.weeks.length}|${calendar.weeks[0].label}|${calendar.weeks[calendar.weeks.length - 1].label}`;
  const kept = loadedCases.get(db);
  if (kept?.key === key) return kept.data;
  const data = readCases(db, calendar);
  loadedCases.set(db, { key, data });
  return data;
}

function readCases(db: Db, calendar: WeekCalendar): CaseData {
  const order = new Map(calendar.weeks.map((w, i) => [w.label, i]));
  const data: CaseData = { cases: new Map(), puroks: new Map(), importOf: new Map() };
  const at = <K, V>(map: Map<K, V>, key: K, make: () => V): V => map.get(key) ?? map.set(key, make()).get(key)!;
  for (const r of db.prepare("SELECT import_id, psgc, week, cases FROM current_case_week").all() as { import_id: number; psgc: string; week: string; cases: number }[]) {
    at(data.cases, r.psgc, () => new Map<number, number>()).set(order.get(r.week)!, r.cases);
    at(data.importOf, r.psgc, () => new Set<number>()).add(r.import_id);
  }
  for (const r of db.prepare("SELECT psgc, week, purok, cases FROM current_purok_week").all() as { psgc: string; week: string; purok: string; cases: number }[]) {
    addPurokCases(at(data.puroks, r.psgc, () => new Map<string, Map<number, number>>()), r.purok, order.get(r.week)!, r.cases);
  }
  return data;
}

export interface Context {
  calendar: WeekCalendar;
  model: ActiveModel;
  delay: number;
  input: FeatureInput;
  data: CaseData;
  town: string;
  purokCounts: Map<string, number>;
}

/** Max Heap order: highest key first, equal ones by code. */
export function byPriority<T extends { psgc: string }>(rows: T[], key: (row: T) => number): T[] {
  const heap = new MaxHeap();
  heap.build(rows.map((r) => ({ id: r.psgc, score: key(r) })));
  const by = new Map(rows.map((r) => [r.psgc, r]));
  return heap.topK(heap.size).map((e) => by.get(String(e.id))!);
}

/**
 * The order of the cluster list: confirmed before possible; within each, by probability. A barangay
 * without a score leads its group, most cases first, since nothing says it is lower.
 */
export const clusterOrder = (r: { cluster: boolean; probability: number | null; total: number | null }): number =>
  (r.cluster ? 10 : 0) + (r.probability ?? 2 + (r.total ?? 0) / 1e6);

/** Every barangay of the town at `origin`: score, level, cluster and whether it is on the list. */
export function evaluate(c: Context, origin: number) {
  const features = featuresAt(c.input, c.town, origin);
  return c.input.barangays
    .filter((b) => b.townPsgc === c.town)
    .map((b) => {
      const { count, total, confirmed: cluster, possible, byCount } = clusterStatus(
        c.data.cases.get(b.psgc) ?? new Map(), c.data.puroks.get(b.psgc), origin, c.delay, c.purokCounts.get(b.psgc));
      const row = features.rows.get(b.psgc);
      const p = row ? probability(c.model.model, row.features) : null;
      const level = p === null ? null : levelOf(c.model.model, p);
      return {
        psgc: b.psgc, probability: p, level, cluster, count, possibleTotal: possible ? total : null, byTotal: false, byCount, total, row, reason: features.missing.get(b.psgc) ?? "",
        onList: cluster || possible || (level !== null && level >= tier1Level(c.model.model)), // BHWs act first
      };
    });
}

/** The barangays on the list the week before: as stored if it was scored then, else worked out from the data. */
export function listedBefore(db: Db, c: Context, origin: number): Set<string> {
  const run = db.prepare("SELECT id FROM score_run WHERE town_psgc = ? AND decision_week = ? ORDER BY id DESC LIMIT 1")
    .get(c.town, c.calendar.weeks[origin - 1].label) as { id: number } | undefined;
  if (!run) return new Set(evaluate(c, origin - 1).filter((r) => r.onList).map((r) => r.psgc));
  const rows = db.prepare("SELECT psgc FROM score WHERE run_id = ? AND tier1 = 1 UNION SELECT psgc FROM score_missing WHERE run_id = ? AND (cluster = 1 OR possible_total IS NOT NULL)").all(run.id, run.id);
  return new Set((rows as { psgc: string }[]).map((r) => r.psgc));
}

const clusterKey = (rows: { psgc: string; cluster: boolean | number; possibleTotal: number | null; byTotal: boolean | number; byCount: boolean | number }[]) =>
  rows.map((r) => [r.psgc, Number(r.cluster), r.possibleTotal, Number(r.byTotal), Number(r.byCount)].join(":")).sort().join(",");

function clustersOf(db: Db, runId: number): string {
  const select = "SELECT psgc, cluster, possible_total AS possibleTotal, by_total AS byTotal, by_count AS byCount FROM";
  return clusterKey(db.prepare(`${select} score WHERE run_id = ? UNION ALL ${select} score_missing WHERE run_id = ?`).all(runId, runId) as Parameters<typeof clusterKey>[0]);
}

/** What a town's decision week is worked out from. Reads only. */
export function prepare(db: Db, townPsgc: string, options: ScoreOptions = {}) {
  const calendar = WeekCalendar.load();
  const model = activeModel(db);
  if (!model) throw new AppError(409, "No model is installed: npm run model -- install FILE.");
  const delayOf = (town: string) => model.model.towns[town]?.reporting_delay_weeks;
  const delay = delayOf(townPsgc);
  if (delay === undefined) throw new AppError(409, "The installed model does not cover this town.");

  const barangays = listBarangays(db);
  const data = loadCases(db, calendar);
  const own = barangays.filter((b) => b.townPsgc === townPsgc).flatMap((b) => [...(data.cases.get(b.psgc)?.keys() ?? [])]);
  if (!own.length) throw new AppError(409, "No case file has been imported for this town.");
  const lastCases = Math.max(...own);

  const current = calendar.weeks.indexOf(calendar.weekOf(manilaToday(options.now)));
  const origin = options.week ? calendar.weeks.indexOf(calendar.week(options.week)) : Math.min(lastCases + delay, current);
  if (origin > current) throw new AppError(400, `${options.week} has not started yet.`);

  const stored = options.stored ?? loadStoredWeather();
  const weather = townWeather(db, stored, townPsgc, calendar);
  const input: FeatureInput = { calendar, barangays, neighbours: loadNeighbours(), cases: data.cases, delayOf, weather };
  const context: Context = { calendar, model, delay, input, data, town: townPsgc, purokCounts: options.purokCounts ?? loadPurokCounts() };
  const week = calendar.weeks[origin].label;
  // the last week this run can use: later weeks in the file were not known at the decision week
  const casesTo = calendar.weeks[Math.min(lastCases, origin - delay)].label;
  return { context, calendar, model, data, input, weather, stored, origin, week, casesTo };
}

export function scoreTown(db: Db, townPsgc: string, options: ScoreOptions = {}): ScoreResult {
  const { context, calendar, model, data, input, weather, origin, week, casesTo } = prepare(db, townPsgc, options);

  if (!weatherFeatures(weather, origin)) {
    // no run is stored, so the last scores stay; clusters need no weather and are still reported
    const complete = [...weather.rain.keys()];
    const found = evaluate(context, origin).filter((r) => r.cluster || r.possibleTotal !== null);
    return {
      status: "waiting_for_weather", week, casesTo,
      weatherTo: complete.length ? calendar.weeks[Math.max(...complete)].label : "none",
      needs: calendar.weeks[origin - WEATHER_DELAY].label,
      clusters: byPriority(found, clusterOrder)
        .map((r) => ({ psgc: r.psgc, confirmed: r.cluster, count: r.count, total: r.total, byCount: r.byCount })),
    };
  }

  const results = evaluate(context, origin);
  const neighbours = input.neighbours;
  const imports = [...new Set(results.flatMap((r) => [r.psgc, ...(neighbours.get(r.psgc) ?? [])]).flatMap((p) => [...(data.importOf.get(p) ?? [])]))].sort((a, b) => a - b);
  const lastWeather = calendar.weeks[origin - WEATHER_DELAY].label;

  const previous = db.prepare("SELECT id, model_version_id, last_weather_week FROM score_run WHERE town_psgc = ? AND decision_week = ? ORDER BY id DESC LIMIT 1")
    .get(townPsgc, week) as { id: number; model_version_id: number; last_weather_week: string } | undefined;
  if (previous && previous.model_version_id === model.versionId && previous.last_weather_week === lastWeather) {
    const used = (db.prepare("SELECT import_id AS id FROM score_run_import WHERE run_id = ? ORDER BY import_id").all(previous.id) as { id: number }[]).map((r) => r.id);
    // a changed rule or a newly filled purok count gives other clusters from the same inputs
    if (used.join() === imports.join() && clustersOf(db, previous.id) === clusterKey(results)) return { status: "unchanged", runId: previous.id, week, casesTo };
  }

  const before = listedBefore(db, context, origin);
  const runId = db.transaction(() => {
    const id = Number(db.prepare(
      `INSERT INTO score_run (town_psgc, decision_week, model_version_id, last_case_week, last_weather_week, last_import_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(townPsgc, week, model.versionId, casesTo, lastWeather, imports[imports.length - 1], (options.now ?? new Date()).toISOString()).lastInsertRowid);
    for (const i of imports) db.prepare("INSERT INTO score_run_import (run_id, import_id) VALUES (?, ?)").run(id, i);
    const scored = db.prepare("INSERT INTO score (run_id, psgc, probability, level, tier1, cluster, new_this_week, possible_total, by_total, by_count, window_total, features) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const unscored = db.prepare("INSERT INTO score_missing (run_id, psgc, reason, cluster, new_this_week, possible_total, by_total, by_count, window_total) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const r of results) {
      const isNew = Number(r.onList && !before.has(r.psgc));
      if (r.probability === null) unscored.run(id, r.psgc, r.reason, Number(r.cluster), isNew, r.possibleTotal, Number(r.byTotal), Number(r.byCount), r.total);
      else scored.run(id, r.psgc, r.probability, r.level, Number(r.onList), Number(r.cluster), isNew, r.possibleTotal, Number(r.byTotal), Number(r.byCount), r.total, JSON.stringify(r.row!.features));
    }
    return id;
  })();
  return { status: "scored", runId, week, casesTo };
}

export interface QueueRow {
  psgc: string;
  name: string;
  probability: number | null;
  level: number | null;
  cluster: boolean;
  newThisWeek: boolean;
  /** Why there is no score; empty when there is one. */
  reason: string;
  /** The barangay total where a cluster is possible but not confirmed; otherwise null. */
  possibleTotal: number | null;
  /** A confirmed cluster that rests on the barangay total: label it (BY_TOTAL_CLUSTER_TEXT). */
  clusterByTotal: boolean;
  /** A cluster confirmed by counting: label it (BY_COUNT_CLUSTER_TEXT). */
  clusterByCount: boolean;
  /** The barangay's cases in the two latest known weeks; null in runs stored before this was kept. */
  total: number | null;
  /** Its number of puroks is registered; without it a cluster can only be possible, never confirmed by count. Read from the registry when asked. */
  purokCountSet: boolean;
}

export interface Queue {
  runId: number;
  week: string;
  casesTo: string;
  weatherTo: string;
  /** Every scored barangay, highest first. */
  ranked: QueueRow[];
  /** Model at or above the cut-off, or a confirmed or possible cluster; not capped. */
  tier1: QueueRow[];
  /**
   * Confirmed clusters first, then possible ones (`cluster` says which), each group by probability.
   * A barangay without a score leads its group, since nothing says it is lower. The app
   * assigns and caps no team visits: the officer decides which to visit, and whether to at all.
   */
  clusters: QueueRow[];
  notScored: QueueRow[];
}

/** The latest run of `week`, else of the latest scored week; nothing if the town was never scored. */
export function queueFor(db: Db, townPsgc: string, week = "", purokCounts: Map<string, number> = loadPurokCounts()): Queue | undefined {
  const run = db.prepare("SELECT * FROM score_run WHERE town_psgc = ? ORDER BY decision_week = ? DESC, decision_week DESC, id DESC LIMIT 1").get(townPsgc, week) as
    | { id: number; decision_week: string; last_case_week: string; last_weather_week: string }
    | undefined;
  if (!run) return undefined;
  type Stored = { psgc: string; name: string; probability: number | null; level: number | null; tier1: number; cluster: number; new_this_week: number; reason: string; possible_total: number | null; by_total: number; by_count: number; window_total: number | null };
  const rows = db.prepare(
    `SELECT s.psgc, b.name, s.probability, s.level, s.tier1, s.cluster, s.new_this_week, '' AS reason, s.possible_total, s.by_total, s.by_count, s.window_total FROM score s JOIN barangay b ON b.psgc = s.psgc WHERE s.run_id = ?
     UNION ALL
     SELECT m.psgc, b.name, NULL, NULL, m.cluster OR m.possible_total IS NOT NULL, m.cluster, m.new_this_week, m.reason, m.possible_total, m.by_total, m.by_count, m.window_total FROM score_missing m JOIN barangay b ON b.psgc = m.psgc WHERE m.run_id = ?`,
  ).all(run.id, run.id) as Stored[];

  const listed = (r: Stored) => r.cluster === 1 || r.possible_total !== null;
  // Highest probability first; a confirmed or possible cluster without a score goes to the front.
  const ordered = byPriority(rows, (r) => r.probability ?? (listed(r) ? 2 : -1));
  const clusters = byPriority(rows.filter(listed), (r) => clusterOrder({ cluster: r.cluster === 1, probability: r.probability, total: r.window_total }));
  const row = (r: Stored): QueueRow => ({
    psgc: r.psgc, name: r.name, probability: r.probability, level: r.level, cluster: r.cluster === 1, newThisWeek: r.new_this_week === 1, reason: r.reason, possibleTotal: r.possible_total, clusterByTotal: r.by_total === 1, clusterByCount: r.by_count === 1, total: r.window_total, purokCountSet: purokCounts.has(r.psgc),
  });
  return {
    runId: run.id, week: run.decision_week, casesTo: run.last_case_week, weatherTo: run.last_weather_week,
    ranked: ordered.filter((r) => r.probability !== null).map(row),
    tier1: ordered.filter((r) => r.tier1 === 1).map(row),
    clusters: clusters.map(row),
    notScored: ordered.filter((r) => r.probability === null).map(row),
  };
}
