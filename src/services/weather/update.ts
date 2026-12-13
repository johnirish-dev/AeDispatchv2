// The weekly weather update, and the only code in the app that calls an outside service. It asks
// Open-Meteo for the recorded grid cells, variables and model, adds the days after the last stored
// one and never changes a stored day. It is off unless WEATHER_FETCH=on. Only coordinates, dates
// and variable names are sent.

import { createHash } from "node:crypto";
import type { Db } from "../../db/connection";
import type { WeekCalendar } from "../../registry/weekCalendar";
import { addDays } from "../../util/dates";
import { DAILY_VARIABLES, Day, MODEL, StoredWeather, TIMEZONE, WeatherError, parseDaily, seriesDays } from "./daily";

export const ENDPOINT = "https://archive-api.open-meteo.com/v1/archive";
const CLIENT_NAME = "weather-download-script";
/** Days already stored that are asked for again, only to see whether the archive has revised them. */
export const OVERLAP_DAYS = 7;

export const fetchEnabled = (env: NodeJS.ProcessEnv = process.env) => env.WEATHER_FETCH === "on";

/** Today in the Philippines (UTC+8, no summer time). */
export const manilaToday = (now = new Date()) => new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);

export function requestUrl(lat: number, lon: number, start: string, end: string): string {
  return `${ENDPOINT}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&start_date=${start}&end_date=${end}` +
    `&daily=${DAILY_VARIABLES.join(",")}&timezone=${encodeURIComponent(TIMEZONE)}&models=${MODEL}`;
}

export interface Request {
  series: string;
  url: string;
  start: string;
  lastStored: string;
}

export function plannedRequests(db: Db, stored: StoredWeather, now = new Date()): Request[] {
  const yesterday = addDays(manilaToday(now), -1);
  return [...stored.series.keys()].sort().map((series) => {
    const entry = stored.manifest.entries.find((e) => e.id === series)!;
    const days = seriesDays(db, stored, series);
    const lastStored = days[days.length - 1].date;
    const start = addDays(lastStored, 1 - OVERLAP_DAYS);
    return { series, start, lastStored, url: requestUrl(entry.requested_lat, entry.requested_lon, start, yesterday) };
  });
}

/** The last day every series has. */
export function weatherStoredTo(db: Db, stored: StoredWeather): string {
  return [...stored.series.keys()].map((id) => seriesDays(db, stored, id).at(-1)!.date).sort()[0];
}

/** True when the last finished week is not stored yet. */
export function updateDue(db: Db, stored: StoredWeather, calendar: WeekCalendar, now = new Date()): boolean {
  return weatherStoredTo(db, stored) < addDays(calendar.weekOf(manilaToday(now)).start, -1);
}

/** Whether an update was already tried today (Manila), successful or not: the app tries at most once a day. */
export function triedToday(db: Db, now = new Date()): boolean {
  const last = (db.prepare("SELECT MAX(fetched_at) AS at FROM weather_fetch").get() as { at: string | null }).at;
  return last !== null && manilaToday(new Date(last)) === manilaToday(now);
}

export type Fetch = (url: string) => Promise<string>;

export const liveFetch: Fetch = async (url) => {
  const response = await fetch(url, { headers: { "User-Agent": CLIENT_NAME }, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new WeatherError(`Open-Meteo answered ${response.status}.`);
  return response.text();
};

export interface Update {
  added: number;
  storedTo: string;
  /** Stored days the archive now reports differently. The stored value is kept. */
  revisions: { series: string; date: string; stored: Day; now: Day }[];
}

/** All series or none: a failure is recorded and nothing is added, so the last scores stay. */
export async function updateWeather(db: Db, stored: StoredWeather, get: Fetch = liveFetch, now = new Date()): Promise<Update> {
  const requests = plannedRequests(db, stored, now);
  const record = db.prepare("INSERT INTO weather_fetch (series, fetched_at, request_url, ok, error, sha256, response) VALUES (?, ?, ?, ?, ?, ?, ?)");
  try {
    const answers: { request: Request; body: string; days: Day[] }[] = [];
    for (const request of requests) {
      const body = await get(request.url);
      const info = JSON.parse(body);
      const entry = stored.manifest.entries.find((e) => e.id === request.series)!;
      if (info.latitude !== entry.returned_lat || info.longitude !== entry.returned_lon) {
        throw new WeatherError(`${request.series}: expected the cell ${entry.returned_lat}, ${entry.returned_lon} but received ${info.latitude}, ${info.longitude}`);
      }
      const days = parseDaily(info, request.series);
      if (days.length && days[0].date !== request.start) throw new WeatherError(`${request.series}: the answer starts at ${days[0].date}, not ${request.start}`);
      answers.push({ request, body, days });
    }
    // only up to the last day every series has, so the two cells stay together
    const upTo = answers.map((a) => a.days.at(-1)?.date ?? a.request.lastStored).sort()[0];
    const update: Update = { added: 0, storedTo: "", revisions: [] };
    db.transaction(() => {
      const insert = db.prepare("INSERT INTO weather_day (series, date, precip_mm, tmean_c, tmin_c, tmax_c, fetch_id) VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const { request, body, days } of answers) {
        const have = new Map(seriesDays(db, stored, request.series).map((d) => [d.date, d]));
        for (const day of days) {
          const old = have.get(day.date);
          if (old && (old.precipMm !== day.precipMm || old.tmeanC !== day.tmeanC || old.tminC !== day.tminC || old.tmaxC !== day.tmaxC)) {
            update.revisions.push({ series: request.series, date: day.date, stored: old, now: day });
          }
        }
        const fetchId = record.run(request.series, now.toISOString(), request.url, 1, "", createHash("sha256").update(body).digest("hex"), body).lastInsertRowid;
        for (const day of days) {
          if (day.date <= request.lastStored || day.date > upTo) continue;
          insert.run(request.series, day.date, day.precipMm, day.tmeanC, day.tminC, day.tmaxC, fetchId);
          update.added++;
        }
      }
    })();
    update.storedTo = weatherStoredTo(db, stored);
    return update;
  } catch (err) {
    for (const r of requests) record.run(r.series, now.toISOString(), r.url, 0, (err as Error).message, "", "");
    throw err;
  }
}
