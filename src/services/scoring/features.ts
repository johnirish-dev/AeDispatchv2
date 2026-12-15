// The model's features for one decision week, by the same rules as model/features.py (the
// reference); tests/fixtures/shared/scoring.json keeps them in step. A value for week w is used at
// decision week t only if it was known by then: cases w + the town's reporting delay, weather w + 1.
// A barangay missing any input gets no features, never a filled value.

import type { Barangay } from "../../registry/barangays";
import type { WeekCalendar } from "../../registry/weekCalendar";
import { dayOfYear } from "../../util/dates";
import type { FEATURES } from "../modelInstall";
import type { WeeklyWeather } from "../weather/daily";

const WINDOW = 4;
export const WEATHER_DELAY = 1;

export type Features = Record<(typeof FEATURES)[number], number>;

export interface FeatureInput {
  calendar: WeekCalendar;
  /** Every registry barangay. */
  barangays: Barangay[];
  neighbours: Map<string, string[]>;
  /** psgc -> (position in the week calendar -> cases). */
  cases: Map<string, Map<number, number>>;
  /** A town's reporting delay in weeks; undefined if the model does not name the town. */
  delayOf: (townPsgc: string) => number | undefined;
  /** The scored town's weekly weather. */
  weather: WeeklyWeather;
}

/** The reasons that mean the barangay's own recent counts are not all known, not only that it has no score. */
export const NO_COUNTS = "no case counts up to this week";
export const MISSING_WEEK = "fewer than 8 weeks of case counts, or a week is missing";

export interface TownFeatures {
  rows: Map<string, { features: Features; neighbourCount: number }>;
  /** psgc -> why there is no score. */
  missing: Map<string, string>;
}

export function featuresAt(input: FeatureInput, townPsgc: string, origin: number): TownFeatures {
  const { calendar, barangays, cases, delayOf } = input;
  const info = new Map(barangays.map((b) => [b.psgc, b]));

  const span = new Map<string, { first: number; last: number; delay: number; end: number }>();
  for (const [psgc, weeks] of cases) {
    const town = info.get(psgc)?.townPsgc;
    const delay = town === undefined ? undefined : delayOf(town);
    if (delay === undefined || !weeks.size) continue;
    const positions = [...weeks.keys()];
    const known = positions.filter((w) => w + delay <= origin);
    span.set(psgc, { first: Math.min(...positions), last: Math.max(...positions), delay, end: known.length ? Math.max(...known) : -1 });
  }
  /** Cases of `WINDOW` weeks ending at `end`, or null unless every one is known at `origin`. */
  const window = (psgc: string, end: number): number | null => {
    let total = 0;
    for (let w = end - WINDOW + 1; w <= end; w++) {
      const n = cases.get(psgc)?.get(w);
      if (n === undefined || w + span.get(psgc)!.delay > origin) return null;
      total += n;
    }
    return total;
  };

  const weather = weatherFeatures(input.weather, origin);
  const season = seasonOf(calendar, origin);
  const out: TownFeatures = { rows: new Map(), missing: new Map() };
  for (const b of barangays.filter((x) => x.townPsgc === townPsgc).sort((a, c) => a.psgc.localeCompare(c.psgc))) {
    const mine = span.get(b.psgc);
    const none = (why: string) => void out.missing.set(b.psgc, why);
    if (!mine || mine.first > origin || mine.last + mine.delay < origin) {
      none(NO_COUNTS);
      continue;
    }
    const own = window(b.psgc, mine.end);
    const before = window(b.psgc, mine.end - WINDOW);
    if (own === null || before === null) {
      none(MISSING_WEEK);
      continue;
    }
    // a neighbour counts if its data reaches this barangay's latest known week
    let total = 0;
    let people = 0;
    let count = 0;
    for (const n of input.neighbours.get(b.psgc) ?? []) {
      const other = span.get(n);
      if (!other || other.first > origin || other.last < mine.end) continue;
      const recent = window(n, other.end);
      if (recent === null) continue;
      total += recent;
      people += info.get(n)!.population;
      count++;
    }
    if (!count) {
      none("no neighbouring barangay with case counts");
      continue;
    }
    if (!weather) {
      none("the weather of the last 8 weeks is not complete");
      continue;
    }
    if (!season) {
      none("the week calendar ends at this week");
      continue;
    }
    out.rows.set(b.psgc, {
      neighbourCount: count,
      features: {
        cases_latest: cases.get(b.psgc)!.get(mine.end)!,
        rate_4w: (own / b.population) * 1000,
        change_4w: ((own - before) / b.population) * 1000,
        neighbour_rate_4w: (total / people) * 1000,
        season_sin: season[0],
        season_cos: season[1],
        ...weather,
        log_population: Math.log(b.population),
        log_density: Math.log(b.population / b.areaKm2),
      },
    });
  }
  return out;
}

/** The four weather features, or null unless the 8 weeks up to the week before are all stored. */
export function weatherFeatures(weather: WeeklyWeather, origin: number) {
  const latest = origin - WEATHER_DELAY;
  const mean = (values: Map<number, number>, end: number) => {
    let total = 0;
    for (let w = end - WINDOW + 1; w <= end; w++) {
      const v = values.get(w);
      if (v === undefined) return null;
      total += v;
    }
    return total / WINDOW;
  };
  const rain14 = mean(weather.rain, latest);
  const rain58 = mean(weather.rain, latest - WINDOW);
  const temp14 = mean(weather.temp, latest);
  const temp58 = mean(weather.temp, latest - WINDOW);
  if (rain14 === null || rain58 === null || temp14 === null || temp58 === null) return null;
  return { rain_1_4: rain14, rain_5_8: rain58, temp_1_4: temp14, temp_5_8: temp58 };
}

/** Sine and cosine of the day of the year on which the first target week starts. */
function seasonOf(calendar: WeekCalendar, origin: number): [number, number] | null {
  const next = calendar.weeks[origin + 1];
  if (!next) return null;
  const angle = (2 * Math.PI * dayOfYear(next.start)) / 365.25;
  return [Math.sin(angle), Math.cos(angle)];
}
