import { describe, expect, it } from "vitest";
import { WeekCalendar } from "../src/registry/weekCalendar";
import { refreshWeather } from "../src/services/refresh";
import { loadStoredWeather, parseDaily, seriesDays } from "../src/services/weather/daily";
import { fetchEnabled, plannedRequests, requestUrl, updateDue, updateWeather, weatherStoredTo } from "../src/services/weather/update";
import { addDays, daysBetween } from "../src/util/dates";
import { count, emptyDb } from "./helpers";

// No test here calls the network: the answers are made up and passed in.
const stored = loadStoredWeather();
const calendar = WeekCalendar.load();
const NOW = new Date("2026-12-13T02:00:00Z");

/** An answer like Open-Meteo's: from the requested start, `known` days with values and then nothing. */
function answer(url: string, change: (day: number, values: number[]) => number[] = (_, v) => v, known = 16) {
  const q = new URL(url).searchParams;
  const entry = stored.manifest.entries.find((e) => e.requested_lat.toFixed(4) === q.get("latitude") && stored.series.has(e.id) && e.requested_lon.toFixed(4) === q.get("longitude"))!;
  const have = new Map(stored.series.get(entry.id)!.map((d) => [d.date, d]));
  const start = q.get("start_date")!;
  const time = Array.from({ length: daysBetween(start, q.get("end_date")!) + 1 }, (_, i) => addDays(start, i));
  const rows = time.map((date, i) => {
    const old = have.get(date);
    if (i >= known) return [null, null, null, null];
    return change(i, old ? [old.precipMm, old.tmeanC, old.tminC, old.tmaxC] : [1.5, 26, 23, 30]);
  });
  const names = ["precipitation_sum", "temperature_2m_mean", "temperature_2m_min", "temperature_2m_max"];
  return JSON.stringify({
    latitude: entry.returned_lat, longitude: entry.returned_lon, timezone: "Asia/Manila",
    daily_units: { precipitation_sum: "mm", temperature_2m_mean: "°C", temperature_2m_min: "°C", temperature_2m_max: "°C" },
    daily: { time, ...Object.fromEntries(names.map((n, k) => [n, rows.map((r) => r[k])])) },
  });
}

describe("the weather update", () => {
  it("asks the recorded cells the same way the committed files were asked", () => {
    for (const entry of stored.manifest.entries.filter((e) => stored.series.has(e.id))) {
      const recorded = (entry as unknown as { request_url: string; requested_start: string; requested_end: string });
      expect(requestUrl(entry.requested_lat, entry.requested_lon, recorded.requested_start, recorded.requested_end)).toBe(recorded.request_url);
    }
    const requests = plannedRequests(emptyDb(), stored, NOW);
    expect(requests.map((r) => r.series)).toEqual(["main", "south"]);
    expect(requests[0].url).toContain("start_date=2026-11-20&end_date=2026-12-12");
  });

  it("is off unless switched on", async () => {
    expect(fetchEnabled({})).toBe(false);
    expect(fetchEnabled({ WEATHER_FETCH: "on" })).toBe(true);
    let calls = 0;
    await refreshWeather(emptyDb(), () => {}, { stored, now: NOW, enabled: false, get: async () => (calls++, "") });
    expect(calls).toBe(0);
  });

  it("adds only days after the last stored one, and keeps the first values", async () => {
    const db = emptyDb();
    expect(weatherStoredTo(db, stored)).toBe("2026-11-26");
    expect(updateDue(db, stored, calendar, NOW)).toBe(true);
    const update = await updateWeather(db, stored, async (url) => answer(url, (i, v) => (i === 0 ? [v[0] + 1, v[1], v[2], v[3]] : v)), NOW);
    expect(update.storedTo).toBe("2026-12-05"); // 7 days asked again, then 9 new ones
    expect(update.added).toBe(18);
    expect(update.revisions.map((r) => r.date)).toEqual(["2026-11-20", "2026-11-20"]);
    expect(seriesDays(db, stored, "main").find((d) => d.date === "2026-11-20")).toEqual(stored.series.get("main")!.find((d) => d.date === "2026-11-20"));
    expect(count(db, "weather_fetch")).toBe(2);

    // the next update adds only what is new
    const next = await updateWeather(db, stored, async (url) => answer(url, (_, v) => v, 9), NOW);
    expect(next.added).toBe(4);
    expect(next.storedTo).toBe("2026-12-07");
  });

  it("adds nothing when an answer is wrong, and records the failure", async () => {
    const bad: ((url: string) => Promise<string>)[] = [
      async () => { throw new Error("no connection"); },
      async (url) => answer(url).replace(/"latitude":[\d.]+/, '"latitude":14'),
      async (url) => answer(url, (i, v) => (i === 8 ? [null as unknown as number, v[1], v[2], v[3]] : v)),
      async (url) => answer(url).replace('"mm"', '"inch"'),
    ];
    for (const get of bad) {
      const db = emptyDb();
      await expect(updateWeather(db, stored, get, NOW)).rejects.toThrow();
      expect(count(db, "weather_day")).toBe(0);
      expect(count(db, "weather_fetch")).toBe(2);
      const log: string[] = [];
      await refreshWeather(db, (l) => log.push(l), { stored, now: new Date("2026-12-14T02:00:00Z"), enabled: true, get }); // the next day
      expect(log.join()).toMatch(/failed .*Weather updated up to 2026-11-26/);
    }
  });

  it("tries at most once a day, after a failure too", async () => {
    const db = emptyDb();
    let calls = 0;
    const get = async () => {
      calls++;
      throw new Error("no connection");
    };
    const at = (time: string) => refreshWeather(db, () => {}, { stored, now: new Date(time), enabled: true, get });
    await at("2026-12-14T01:00:00Z");
    await at("2026-12-14T07:00:00Z");
    expect(calls).toBe(1);
    await at("2026-12-15T01:00:00Z");
    expect(calls).toBe(2);
  });

  it("drops empty days only at the end", () => {
    const url = plannedRequests(emptyDb(), stored, NOW)[0].url;
    expect(parseDaily(JSON.parse(answer(url)), "main")).toHaveLength(16);
  });
});
