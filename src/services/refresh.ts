// Brings the weather up to date (only if the fetch is switched on), then scores every town that has
// cases. A failed fetch keeps the stored weather and the last scores; it is tried again later.

import type { Db } from "../db/connection";
import { loadTowns } from "../registry/towns";
import { WeekCalendar } from "../registry/weekCalendar";
import { scoreTown } from "./scoring/score";
import { StoredWeather, loadStoredWeather } from "./weather/daily";
import { Fetch, fetchEnabled, liveFetch, triedToday, updateDue, updateWeather, weatherStoredTo } from "./weather/update";

export async function refreshWeather(
  db: Db,
  log: (line: string) => void,
  options: { stored?: StoredWeather; get?: Fetch; now?: Date; enabled?: boolean } = {},
): Promise<void> {
  if (!(options.enabled ?? fetchEnabled())) return;
  const stored = options.stored ?? loadStoredWeather();
  if (!updateDue(db, stored, WeekCalendar.load(), options.now) || triedToday(db, options.now)) return;
  try {
    const update = await updateWeather(db, stored, options.get ?? liveFetch, options.now);
    log(`Weather updated up to ${update.storedTo} (${update.added} day(s) added).`);
    if (update.revisions.length) log(`${update.revisions.length} stored day(s) are now reported differently; the first values are kept.`);
  } catch (err) {
    log(`Weather update failed (${(err as Error).message}). Weather updated up to ${weatherStoredTo(db, stored)}; will try again.`);
  }
}

export async function refresh(db: Db, log: (line: string) => void): Promise<void> {
  await refreshWeather(db, log);
  const towns = db.prepare("SELECT DISTINCT town_psgc AS town FROM case_import").all() as { town: string }[];
  const names = new Map(loadTowns().map((t) => [t.psgc, t.name]));
  for (const { town } of towns) {
    try {
      const result = scoreTown(db, town);
      if (result.status === "scored") log(`Scored ${names.get(town)} for ${result.week} (cases up to ${result.casesTo}).`);
      else if (result.status === "waiting_for_weather") log(`${names.get(town)}: ${result.week} needs weather up to ${result.needs}, stored up to ${result.weatherTo}.`);
    } catch (err) {
      log(`${names.get(town)}: not scored. ${(err as Error).message}`);
    }
  }
}
