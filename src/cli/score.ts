// npm run score -- --town Daraga [--week 2026-W48]
// Scores the town from the imported cases and the stored weather, then prints the queue.

import { findTown } from "../services/accounts";
import { BY_COUNT_CLUSTER_TEXT, BY_TOTAL_CLUSTER_TEXT, POSSIBLE_CLUSTER_TEXT } from "../services/scoring/cluster";
import { LEVELS } from "../services/scoring/predict";
import { QueueRow, queueFor, scoreTown } from "../services/scoring/score";
import { listBarangays } from "../registry/barangays";
import { refreshWeather } from "../services/refresh";
import { database, parseArgs, run } from "./common";

const line = (r: QueueRow, i: number) =>
  `${String(i + 1).padStart(3)}. ${r.name.padEnd(34)} ${r.probability === null ? `not scored (${r.reason})` : r.probability.toFixed(4)}  ` +
  `${r.level === null ? "" : LEVELS[r.level]}${r.cluster ? "  confirmed cluster" : ""}${r.clusterByTotal ? ` (${BY_TOTAL_CLUSTER_TEXT})` : ""}${r.clusterByCount ? ` (${BY_COUNT_CLUSTER_TEXT}; barangay total ${r.total})` : ""}${r.possibleTotal === null ? "" : `  ${POSSIBLE_CLUSTER_TEXT} (barangay total ${r.possibleTotal})`}${r.newThisWeek ? "  new this week" : ""}`;

run(async () => {
  const { options } = parseArgs(process.argv.slice(2));
  if (!options.town) throw new Error("Use: npm run score -- --town TOWN [--week 2026-W48]");
  const town = findTown(options.town);
  const db = database();
  await refreshWeather(db, (l) => console.log(l));
  const result = scoreTown(db, town.psgc, { week: options.week });
  if (result.status === "waiting_for_weather") {
    const names = new Map(listBarangays(db).map((b) => [b.psgc, b.name]));
    console.log(`${result.week} was not scored: it needs weather up to ${result.needs}, and it is stored up to ${result.weatherTo}.`);
    for (const c of result.clusters) {
      console.log(c.confirmed
        ? `${names.get(c.psgc)}: confirmed cluster (${c.count} cases${c.byTotal ? `; ${BY_TOTAL_CLUSTER_TEXT}` : ""}${c.byCount ? `; ${BY_COUNT_CLUSTER_TEXT}` : ""})`
        : `${names.get(c.psgc)}: ${POSSIBLE_CLUSTER_TEXT} (barangay total ${c.total})`);
    }
    console.log(`Cases up to ${result.casesTo}. Earlier scores are kept.`);
    return;
  }
  const queue = queueFor(db, town.psgc)!;
  const label = (db.prepare("SELECT data_label FROM database_label WHERE id = 1").get() as { data_label: string }).data_label;
  console.log(`${label} data. ${town.name}, decision week ${result.week}: cases up to ${result.casesTo}${result.status === "unchanged" ? " (nothing new)" : ""}.`);
  if (queue.week !== result.week) console.log(`A later week (${queue.week}) is already stored; the list below is for it.`);
  console.log(`\nTier 1 (${queue.tier1.length}):`);
  queue.tier1.forEach((r, i) => console.log(line(r, i)));
  console.log(`\nClusters, confirmed first, then possible (${queue.clusters.length}). The officer decides which to visit, if any.`);
  queue.clusters.forEach((r, i) => console.log(line(r, i)));
  console.log("\nHighest ten:");
  queue.ranked.slice(0, 10).forEach((r, i) => console.log(line(r, i)));
  if (queue.notScored.length) console.log(`\nNot scored: ${queue.notScored.length} (${queue.notScored[0].reason})`);
});
