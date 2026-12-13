// npm run weather -- urls     the exact addresses the next update would ask for (no network)
// npm run weather -- status   how far the stored weather reaches (no network)
// npm run weather -- fetch    one update now; needs WEATHER_FETCH=on

import { loadStoredWeather } from "../services/weather/daily";
import { fetchEnabled, plannedRequests, updateWeather, weatherStoredTo } from "../services/weather/update";
import { database, parseArgs, run } from "./common";

run(async () => {
  const { action } = parseArgs(process.argv.slice(2));
  if (!["urls", "status", "fetch"].includes(action)) throw new Error("Use: npm run weather -- urls|status|fetch");
  const db = database();
  const stored = loadStoredWeather();
  if (action === "urls") for (const r of plannedRequests(db, stored)) console.log(`${r.series} (stored to ${r.lastStored}):\n${r.url}`);
  else if (action === "status") console.log(`Weather stored up to ${weatherStoredTo(db, stored)}. Fetch is ${fetchEnabled() ? "on" : "off"}.`);
  else {
    if (!fetchEnabled()) throw new Error("The fetch is off. Set WEATHER_FETCH=on in .env to allow it.");
    const update = await updateWeather(db, stored);
    console.log(`Added ${update.added} day(s); weather stored up to ${update.storedTo}.`);
    console.log(update.revisions.length ? "Stored days now reported differently (the stored values are kept):" : "The days already stored are reported unchanged.");
    for (const r of update.revisions) console.log(`  ${r.series} ${r.date}: stored ${JSON.stringify(r.stored)}, now ${JSON.stringify(r.now)}`);
  }
});
