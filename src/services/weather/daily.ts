// Daily and weekly weather, by the same rules as model/weather.py (the reference). Reads the
// committed files and the days stored since; it never uses the network.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "../../db/connection";
import type { WeekCalendar } from "../../registry/weekCalendar";
import { addDays } from "../../util/dates";

export const WEATHER_DIR = path.join(__dirname, "..", "..", "..", "data", "weather");
export const MODEL = "era5";
export const TIMEZONE = "Asia/Manila";
export const DAILY_VARIABLES = ["precipitation_sum", "temperature_2m_mean", "temperature_2m_min", "temperature_2m_max"] as const;
const UNITS: Record<string, string> = { precipitation_sum: "mm", temperature_2m_mean: "°C", temperature_2m_min: "°C", temperature_2m_max: "°C" };

export interface Day {
  date: string;
  precipMm: number;
  tmeanC: number;
  tminC: number;
  tmaxC: number;
}

export interface SeriesEntry {
  id: string;
  file: string;
  sha256: string;
  requested_lat: number;
  requested_lon: number;
  returned_lat: number;
  returned_lon: number;
}

export interface Manifest {
  model: string;
  timezone: string;
  town_series: Record<string, { components: string[] }>;
  entries: SeriesEntry[];
}

export interface StoredWeather {
  manifest: Manifest;
  /** The committed days of every series a town uses. */
  series: Map<string, Day[]>;
}

export class WeatherError extends Error {}

/** Daily rows from an Open-Meteo response. Missing values at the end are dropped; a gap or a missing value anywhere else is an error. */
export function parseDaily(info: any, source: string): Day[] { // eslint-disable-line @typescript-eslint/no-explicit-any
  const daily = info?.daily;
  if (!daily || !Array.isArray(daily.time)) throw new WeatherError(`${source}: the response has no daily data`);
  for (const v of DAILY_VARIABLES) {
    if (!Array.isArray(daily[v]) || daily[v].length !== daily.time.length) throw new WeatherError(`${source}: ${v} is missing or of another length`);
    if (info.daily_units?.[v] !== UNITS[v]) throw new WeatherError(`${source}: unexpected unit for ${v}`);
  }
  if (info.timezone !== TIMEZONE) throw new WeatherError(`${source}: time zone is "${info.timezone}", expected "${TIMEZONE}"`);

  let length = daily.time.length;
  while (length && DAILY_VARIABLES.some((v) => daily[v][length - 1] === null)) length--;
  if (!length) return [];
  const days: Day[] = [];
  for (let i = 0; i < length; i++) {
    const date = addDays(daily.time[0], i);
    if (daily.time[i] !== date) throw new WeatherError(`${source}: expected ${date} but found ${daily.time[i]}`);
    const values = DAILY_VARIABLES.map((v) => daily[v][i]);
    if (!values.every((v) => typeof v === "number" && Number.isFinite(v))) throw new WeatherError(`${source}: ${date} has a missing value`);
    if (values[0] < 0) throw new WeatherError(`${source}: ${date} has negative precipitation`);
    days.push({ date, precipMm: values[0], tmeanC: values[1], tminC: values[2], tmaxC: values[3] });
  }
  return days;
}

// The stored weather files are read, checked against their recorded SHA-256 and parsed once, then kept until the
// manifest or one of the files changes on disk (its size or modified time), so a page does not repeat that work.
const keptWeather = new Map<string, { key: string; stored: StoredWeather }>();

function weatherFilesKey(dir: string): string {
  const stamp = (file: string) => {
    const s = fs.statSync(path.join(dir, file));
    return `${file}:${s.size}:${s.mtimeMs}`;
  };
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as Manifest;
  return [stamp("manifest.json"), ...manifest.entries.map((e) => stamp(e.file))].join("|");
}

export function loadStoredWeather(dir: string = WEATHER_DIR): StoredWeather {
  const key = weatherFilesKey(dir);
  const kept = keptWeather.get(dir);
  if (kept?.key === key) return kept.stored;
  const stored = readStoredWeather(dir);
  keptWeather.set(dir, { key, stored });
  return stored;
}

function readStoredWeather(dir: string): StoredWeather {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as Manifest;
  if (manifest.model !== MODEL || manifest.timezone !== TIMEZONE) throw new WeatherError("The weather manifest is for another model or time zone.");
  const series = new Map<string, Day[]>();
  for (const id of new Set(Object.values(manifest.town_series).flatMap((t) => t.components))) {
    const entry = manifest.entries.find((e) => e.id === id);
    if (!entry) throw new WeatherError(`The weather manifest has no series "${id}".`);
    const bytes = fs.readFileSync(path.join(dir, entry.file));
    if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) throw new WeatherError(`${entry.file} does not match its recorded SHA-256.`);
    series.set(id, parseDaily(JSON.parse(bytes.toString("utf8")), id));
  }
  return { manifest, series };
}

/** The committed days of a series and the ones stored after them. */
export function seriesDays(db: Db, stored: StoredWeather, id: string): Day[] {
  const committed = stored.series.get(id) ?? [];
  const last = committed.length ? committed[committed.length - 1].date : "";
  const added = db
    .prepare("SELECT date, precip_mm AS precipMm, tmean_c AS tmeanC, tmin_c AS tminC, tmax_c AS tmaxC FROM weather_day WHERE series = ? AND date > ? ORDER BY date")
    .all(id, last) as Day[];
  return [...committed, ...added];
}

/** The equal-weight average of the series, day by day, over the days all of them have. */
export function averageDaily(series: Day[][]): Day[] {
  const [first = [], ...others] = series;
  const by = others.map((days) => new Map(days.map((d) => [d.date, d])));
  const round = (x: number) => Math.round(x * 1e6) / 1e6; // rounds away floating-point noise
  return first.flatMap((day) => {
    const same = [day, ...by.map((m) => m.get(day.date))];
    if (same.some((d) => !d)) return [];
    const mean = (key: "precipMm" | "tmeanC" | "tminC" | "tmaxC") => round(same.reduce((sum, d) => sum + d![key], 0) / same.length);
    return [{ date: day.date, precipMm: mean("precipMm"), tmeanC: mean("tmeanC"), tminC: mean("tminC"), tmaxC: mean("tmaxC") }];
  });
}

export interface WeeklyWeather {
  /** Rain total (mm) and mean temperature, by position in the week calendar; complete weeks only. */
  rain: Map<number, number>;
  temp: Map<number, number>;
}

export function weeklyWeather(days: Day[], calendar: WeekCalendar): WeeklyWeather {
  const by = new Map(days.map((d) => [d.date, d]));
  const rain = new Map<number, number>();
  const temp = new Map<number, number>();
  calendar.weeks.forEach((week, i) => {
    const mine = Array.from({ length: 7 }, (_, k) => by.get(addDays(week.start, k)));
    if (mine.some((d) => !d)) return;
    rain.set(i, mine.reduce((sum, d) => sum + d!.precipMm, 0));
    temp.set(i, mine.reduce((sum, d) => sum + d!.tmeanC, 0) / 7);
  });
  return { rain, temp };
}

export function townWeather(db: Db, stored: StoredWeather, townPsgc: string, calendar: WeekCalendar): WeeklyWeather {
  const series = stored.manifest.town_series[townPsgc];
  if (!series) throw new WeatherError(`There is no weather series for town ${townPsgc}.`);
  return weeklyWeather(averageDaily(series.components.map((id) => seriesDays(db, stored, id))), calendar);
}
