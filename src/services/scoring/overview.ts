// What the dashboard and the priority queue show, for one town. It only reads: scores are the stored
// ones (with the week they are for), and the clusters are worked out from the cases for the current
// decision week, so they are there when a week cannot be scored yet.

import type { Db } from "../../db/connection";
import type { WeekCalendar, Week } from "../../registry/weekCalendar";
import { addDays } from "../../util/dates";
import { activeModel } from "../modelInstall";
import { StoredWeather, averageDaily, loadStoredWeather, seriesDays } from "../weather/daily";
import { WEATHER_DELAY, weatherFeatures } from "./features";
import { Queue, QueueRow, ScoreOptions, byPriority, clusterOrder, evaluate, listedBefore, prepare, queueFor } from "./score";

const NOT_SCORED_YET = "this week has not been scored yet";

export interface WeatherSummary {
  /** The last stored day, and the seven days ending on it. */
  from: string;
  to: string;
  rainMm: number;
  meanTempC: number;
}

export interface Overview {
  /** Why there is nothing to show. */
  problem: "no_model" | "no_cases" | null;
  weather: WeatherSummary | null;
  /** The current decision week, and the last week of cases it uses. */
  week: Week | null;
  casesTo: Week | null;
  /** The last week of weather the current week needs, while it is not stored; otherwise null. */
  needsWeather: Week | null;
  /** Clusters of the current week: confirmed first, then possible. */
  clusters: QueueRow[];
  /** The stored scores; `current` is false when they are for another week than `week`. */
  scores: (Omit<Queue, "clusters" | "week" | "casesTo" | "weatherTo" | "runId"> & { week: Week; casesTo: Week; current: boolean }) | null;
}

/** Rain and mean temperature of the last seven stored days, by the town's daily series. */
function weatherSummary(db: Db, stored: StoredWeather, townPsgc: string): WeatherSummary | null {
  const series = stored.manifest.town_series[townPsgc];
  if (!series) return null;
  const days = averageDaily(series.components.map((id) => seriesDays(db, stored, id))).slice(-7);
  if (days.length < 7 || addDays(days[0].date, 6) !== days[6].date) return null;
  return {
    from: days[0].date,
    to: days[6].date,
    rainMm: days.reduce((sum, d) => sum + d.precipMm, 0),
    meanTempC: days.reduce((sum, d) => sum + d.tmeanC, 0) / 7,
  };
}

function scoresOf(calendar: WeekCalendar, queue: Queue | undefined, week: string): Overview["scores"] {
  if (!queue) return null;
  const { ranked, tier1, notScored } = queue;
  return { week: calendar.week(queue.week), casesTo: calendar.week(queue.casesTo), current: queue.week === week, ranked, tier1, notScored };
}

export function townOverview(db: Db, townPsgc: string, options: ScoreOptions = {}): Overview {
  const stored = options.stored ?? loadStoredWeather();
  const empty = { weather: weatherSummary(db, stored, townPsgc), week: null, casesTo: null, needsWeather: null, clusters: [], scores: null };
  if (!activeModel(db)) return { problem: "no_model", ...empty };
  const has = db.prepare("SELECT 1 FROM current_case_week c JOIN barangay b ON b.psgc = c.psgc WHERE b.town_psgc = ? LIMIT 1").get(townPsgc);
  if (!has) return { problem: "no_cases", ...empty };

  const { context, calendar, input, weather, origin, week, casesTo } = prepare(db, townPsgc, { ...options, stored });
  const queue = queueFor(db, townPsgc, week, context.purokCounts);
  const current = queue?.week === week ? new Map([...queue.ranked, ...queue.notScored].map((r) => [r.psgc, r])) : undefined;
  const names = new Map(input.barangays.map((b) => [b.psgc, b.name]));
  const found = evaluate(context, origin).filter((r) => r.cluster || r.possibleTotal !== null);
  const before = found.length && !current ? listedBefore(db, context, origin) : new Set<string>();

  const clusters: QueueRow[] = found.map((r) => {
    const scored = current?.get(r.psgc);
    const probability = scored?.probability ?? null;
    return {
      psgc: r.psgc, name: names.get(r.psgc)!, probability, level: scored?.level ?? null, cluster: r.cluster,
      newThisWeek: scored ? scored.newThisWeek : !before.has(r.psgc),
      reason: probability === null ? scored?.reason || r.reason || NOT_SCORED_YET : "",
      possibleTotal: r.possibleTotal, clusterByTotal: false, clusterByCount: r.byCount, total: r.total, purokCountSet: context.purokCounts.has(r.psgc),
    };
  });

  return {
    problem: null,
    weather: empty.weather,
    week: calendar.week(week),
    casesTo: calendar.week(casesTo),
    needsWeather: weatherFeatures(weather, origin) ? null : calendar.weeks[origin - WEATHER_DELAY],
    clusters: byPriority(clusters, clusterOrder),
    scores: scoresOf(calendar, queue, week),
  };
}
