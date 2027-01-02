import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadNeighbours } from "../src/registry/adjacency";
import { loadBarangays, syncBarangays } from "../src/registry/barangays";
import { WeekCalendar } from "../src/registry/weekCalendar";
import { addOfficer } from "../src/services/accounts";
import { importCases } from "../src/services/caseImport";
import { installModel } from "../src/services/modelInstall";
import type { ModelFile } from "../src/services/modelInstall";
import { addPurokCases, clusterStatus } from "../src/services/scoring/cluster";
import { featuresAt } from "../src/services/scoring/features";
import { levelOf, probability, tier1Level } from "../src/services/scoring/predict";
import { townOverview } from "../src/services/scoring/overview";
import { queueFor, scoreTown } from "../src/services/scoring/score";
import { Day, StoredWeather, averageDaily, loadStoredWeather, weeklyWeather } from "../src/services/weather/daily";
import { count, emptyDb } from "./helpers";

// Made-up cases and weather for real barangay codes: SYNTHETIC. Written by the Python reference.
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "shared", "scoring.json"), "utf8"));
const MODEL_TEXT = fs.readFileSync(path.join(__dirname, "..", "data", "models", "SYNTHETIC_model.json"), "utf8");
const model = JSON.parse(MODEL_TEXT) as ModelFile;
const calendar = WeekCalendar.load();
const at = (week: string) => calendar.weeks.findIndex((w) => w.label === week);
const barangays = loadBarangays();
const DARAGA = "0500503000";
const LEGAZPI = "0500506000";

const series: Day[][] = fixture.weather.map((rows: any[]) => // eslint-disable-line @typescript-eslint/no-explicit-any
  rows.map((r) => ({ date: r.date, precipMm: r.precip_mm, tmeanC: r.tmean_c, tminC: r.tmin_c, tmaxC: r.tmax_c })));
const weekly = weeklyWeather(averageDaily(series), calendar);

describe("the same results as the Python reference", () => {
  it("weekly weather from the two daily series", () => {
    expect(weekly.rain.size).toBe(fixture.weekly_weather.length); // the partial week is left out
    for (const w of fixture.weekly_weather) {
      expect(weekly.rain.get(at(w.week))).toBeCloseTo(w.precip_total_mm, 9);
      expect(weekly.temp.get(at(w.week))).toBeCloseTo(w.tmean_c, 9);
    }
  });

  for (const variant of fixture.variants) {
    it(`features, probabilities, levels and clusters when ${variant.title}`, () => {
      const cases = new Map<string, Map<number, number>>();
      const puroks = new Map<string, Map<string, Map<number, number>>>();
      for (const [town, data] of Object.entries<any>(variant.counts)) { // eslint-disable-line @typescript-eslint/no-explicit-any
        for (const b of barangays.filter((x) => x.townPsgc === town)) {
          const weeks = calendar.weeks.slice(at(data.first_week), at(data.last_week) + 1);
          cases.set(b.psgc, new Map(weeks.map((w) => [at(w.label), 0])));
        }
        for (const [psgc, week, n] of data.totals) cases.get(psgc)!.set(at(week), cases.get(psgc)!.get(at(week))! + n);
        for (const [psgc, week, purok, n] of data.puroks) {
          cases.get(psgc)!.set(at(week), cases.get(psgc)!.get(at(week))! + n);
          const mine = puroks.get(psgc) ?? puroks.set(psgc, new Map()).get(psgc)!;
          addPurokCases(mine, purok, at(week), n);
        }
      }
      const origin = at(fixture.decision_week);
      const got = featuresAt(
        { calendar, barangays, neighbours: loadNeighbours(), cases, delayOf: () => fixture.reporting_delay_weeks, weather: weekly },
        fixture.town, origin);
      expect(got.missing.size).toBe(0);
      expect([...got.rows.keys()]).toEqual(variant.expected.map((e: { psgc: string }) => e.psgc));
      for (const want of variant.expected) {
        const row = got.rows.get(want.psgc)!;
        for (const [name, value] of Object.entries(want.features)) expect(row.features[name as keyof typeof row.features], `${want.psgc} ${name}`).toBeCloseTo(value as number, 9);
        expect(row.neighbourCount).toBe(want.neighbours);
        const p = probability(model, row.features);
        expect(p).toBeCloseTo(want.probability, 9);
        expect(levelOf(model, p)).toBe(want.level);
        const status = clusterStatus(cases.get(want.psgc)!, puroks.get(want.psgc), origin, fixture.reporting_delay_weeks, fixture.purok_counts[want.psgc]);
        const cluster = status.confirmed;
        expect(cluster, want.psgc).toBe(want.cluster);
        expect(status.possible ? status.total : null, want.psgc).toBe(want.possible_total);
        expect(status.byCount, want.psgc).toBe(want.by_count);
        expect(cluster || status.possible || levelOf(model, p)! >= tier1Level(model)).toBe(want.on_list);
      }
    });
  }
});

// ---- scoring from the database ------------------------------------------------------------------

/** The made-up series stand in for the stored files. */
const stored: StoredWeather = {
  manifest: { ...loadStoredWeather().manifest },
  series: new Map([["main", series[0]], ["south", series[1]]]),
};
const NOW = new Date("2026-06-03T02:00:00Z"); // a day of 2026-W22
/** No purok counts unless a test gives them: the registry file is filled in by hand. */
const AT_NOW = { now: NOW, stored, purokCounts: new Map<string, number>() };

function setup() {
  const db = emptyDb();
  syncBarangays(db, barangays);
  const id = addOfficer(db, { username: "maria", town: "Daraga", password: "a long password" });
  const officer = { id, townPsgc: DARAGA };
  installModel(db, MODEL_TEXT);
  return { db, officer };
}
const names = new Map(barangays.map((b) => [b.psgc, b.name]));
const csv = (town: string, from = "2026-W01", to = "2026-W20") => {
  const data = fixture.variants[0].counts[town];
  const cell = (s: string) => `"${s}"`;
  const rows: [string, string, string, number][] = [
    ...data.totals.map(([p, w, n]: [string, string, number]) => [p, w, "", n]),
    ...data.puroks,
  ];
  const codes = barangays.filter((b) => b.townPsgc === town).map((b) => b.psgc).sort();
  const last = codes[codes.length - 1];
  for (const week of [from, to]) if (!rows.some((r) => r[0] === last && r[1] === week)) rows.push([last, week, "", 0]);
  return "week,barangay,purok,cases\n" + rows.filter((r) => r[1] >= from && r[1] <= to).map(([p, w, purok, n]) => `${w},${cell(names.get(p)!)},${purok},${n}`).join("\n") + "\n";
};

describe("scoring a town", () => {
  it("scores the last case week plus the delay, stores the inputs and builds the queue", () => {
    const { db, officer } = setup();
    importCases(db, officer, { name: "a.csv", text: csv(DARAGA) }, "SYNTHETIC");
    const result = scoreTown(db, DARAGA, AT_NOW);
    expect(result).toMatchObject({ status: "scored", week: "2026-W22", casesTo: "2026-W20" });
    const queue = queueFor(db, DARAGA)!;
    expect(queue.ranked).toHaveLength(54);
    expect(queue.ranked.map((r) => r.probability)).toEqual([...queue.ranked.map((r) => r.probability!)].sort((a, b) => b - a));
    // confirmed and possible clusters in one list, by priority, each marked; nothing is capped
    expect(queue.clusters.map((r) => r.psgc).sort()).toEqual(["0500503001", "0500503003", "0500503004", "0500503005"]);
    expect(queue.clusters[0].psgc).toBe("0500503005"); // the confirmed one first, whatever the others score
    for (const confirmed of [true, false]) { // by probability within each group
      const mine = queue.clusters.filter((r) => r.cluster === confirmed).map((r) => r.probability!);
      expect(mine).toEqual([...mine].sort((a, b) => b - a));
    }
    expect(queue.clusters.map((r) => r.psgc).every((p) => queue.tier1.some((r) => r.psgc === p))).toBe(true); // possible ones too
    expect(queue.clusters.filter((r) => r.cluster).map((r) => r.psgc)).toEqual(["0500503005"]); // 005 writes one purok as "1A" and " 1a "
    expect(queue.clusters.some((r) => r.clusterByTotal)).toBe(false); // the barangay total never confirms a cluster
    expect(queue.clusters.every((r) => r.purokCountSet === false)).toBe(true); // AT_NOW registers no purok count: the screens say "number of puroks not set"
    expect(queueFor(db, DARAGA, "", new Map([["0500503003", 4]]))!.clusters.map((r) => [r.psgc, r.purokCountSet]).sort()[1]).toEqual(["0500503003", true]);
    // puroks one week and only a total the next, puroks long before, or no purok at all (003, 12 cases): possible, so no team visit
    expect(queue.clusters.filter((r) => !r.cluster).map((r) => [r.psgc, r.possibleTotal]).sort()).toEqual([["0500503001", 4], ["0500503003", 12], ["0500503004", 4]]);
    expect(queue.tier1.length).toBeGreaterThanOrEqual(queue.clusters.filter((r) => r.cluster).length);
    expect(queue).not.toHaveProperty("teamVisitsPerWeekMax");
    expect(count(db, "score_run_import")).toBe(1);
    expect(scoreTown(db, DARAGA, AT_NOW).status).toBe("unchanged");
    expect(count(db, "score_run")).toBe(1);
  });

  it("confirms by count where a purok count is registered, and scores again when one is filled", () => {
    const { db, officer } = setup();
    importCases(db, officer, { name: "a.csv", text: csv(DARAGA) }, "SYNTHETIC");
    scoreTown(db, DARAGA, AT_NOW);
    const purokCounts = new Map([["0500503004", 1], ["0500503003", 4]]); // 4 cases cannot fit 1 purok; 12 cannot fit 4 at 2 each
    expect(scoreTown(db, DARAGA, { ...AT_NOW, purokCounts }).status).toBe("scored");
    const row = queueFor(db, DARAGA)!.clusters.find((r) => r.psgc === "0500503004")!;
    expect(row).toMatchObject({ cluster: true, clusterByCount: true, clusterByTotal: false, possibleTotal: null, total: 4 });
    // 003 has no purok in its file at all: counting against its 4 puroks still confirms it
    expect(queueFor(db, DARAGA)!.clusters.find((r) => r.psgc === "0500503003")).toMatchObject({ cluster: true, clusterByCount: true, possibleTotal: null, total: 12 });
    expect(scoreTown(db, DARAGA, { ...AT_NOW, purokCounts }).status).toBe("unchanged");
  });

  it("records the other town's import when it feeds the neighbour counts, and keeps earlier runs", () => {
    const { db, officer } = setup();
    importCases(db, officer, { name: "a.csv", text: csv(DARAGA) }, "SYNTHETIC");
    scoreTown(db, DARAGA, AT_NOW);
    const other = { id: addOfficer(db, { username: "ana", town: "City of Legazpi", password: "a long password" }), townPsgc: LEGAZPI };
    importCases(db, other, { name: "b.csv", text: csv(LEGAZPI) }, "SYNTHETIC");
    expect(scoreTown(db, DARAGA, AT_NOW).status).toBe("scored");
    expect(count(db, "score_run")).toBe(2);
    expect(count(db, "score_run_import")).toBe(3);
  });

  it("marks who is new on the list since the week before", () => {
    const { db, officer } = setup();
    importCases(db, officer, { name: "a.csv", text: csv(DARAGA) }, "SYNTHETIC");
    scoreTown(db, DARAGA, { ...AT_NOW, week: "2026-W21" }); // the week before, as stored
    const before = new Set(queueFor(db, DARAGA)!.tier1.map((r) => r.psgc));
    scoreTown(db, DARAGA, AT_NOW);
    for (const r of queueFor(db, DARAGA)!.tier1) expect(r.newThisWeek).toBe(!before.has(r.psgc));

    const fresh = setup(); // no earlier run: worked out from the data, with the same answer
    importCases(fresh.db, fresh.officer, { name: "a.csv", text: csv(DARAGA) }, "SYNTHETIC");
    scoreTown(fresh.db, DARAGA, AT_NOW);
    expect(queueFor(fresh.db, DARAGA)!.tier1.map((r) => r.newThisWeek)).toEqual(queueFor(db, DARAGA)!.tier1.map((r) => r.newThisWeek));
  });

  it("stores nothing without the weather, and still reports the clusters", () => {
    const { db, officer } = setup();
    importCases(db, officer, { name: "a.csv", text: csv(DARAGA) }, "SYNTHETIC");
    const short = { ...stored, series: new Map([...stored.series].map(([id, days]) => [id, days.filter((d) => d.date < "2026-05-24")])) };
    const result = scoreTown(db, DARAGA, { ...AT_NOW, stored: short });
    expect(result).toMatchObject({ status: "waiting_for_weather", week: "2026-W22", needs: "2026-W21", weatherTo: "2026-W20" });
    const listed = result.status === "waiting_for_weather" ? result.clusters : [];
    expect(listed.map((c) => [c.psgc, c.confirmed]).sort()).toEqual([["0500503001", false], ["0500503003", false], ["0500503004", false], ["0500503005", true]]);
    expect(listed[0].psgc).toBe("0500503005"); // confirmed first, though a possible one has more cases
    expect(listed.map((c) => c.confirmed)).toEqual([true, false, false, false]);
    expect(listed.slice(1).map((c) => c.total)).toEqual([12, 4, 4]);
    expect(count(db, "score_run")).toBe(0);
  });

  it("gives the screens the stored scores and the current clusters, without writing", () => {
    const { db, officer } = setup();
    expect(townOverview(db, DARAGA, AT_NOW)).toMatchObject({ problem: "no_cases", clusters: [], scores: null });
    importCases(db, officer, { name: "a.csv", text: csv(DARAGA) }, "SYNTHETIC");
    const short = { ...stored, series: new Map([...stored.series].map(([id, days]) => [id, days.filter((d) => d.date < "2026-05-24")])) };

    // never scored, and the week cannot be: every cluster is unscored and says why
    const waiting = townOverview(db, DARAGA, { ...AT_NOW, stored: short });
    expect(waiting).toMatchObject({ problem: null, week: { label: "2026-W22" }, needsWeather: { label: "2026-W21" }, scores: null });
    expect(waiting.clusters.map((c) => c.cluster)).toEqual([true, false, false, false]);
    expect(waiting.clusters.every((c) => c.probability === null && /weather/.test(c.reason))).toBe(true);
    expect(waiting.weather).toMatchObject({ to: "2026-05-23", from: "2026-05-17" });
    expect(count(db, "score_run")).toBe(0);

    // scored the week before only: those scores are marked as not current
    scoreTown(db, DARAGA, { ...AT_NOW, week: "2026-W21" });
    const stale = townOverview(db, DARAGA, { ...AT_NOW, stored: short });
    expect(stale.scores).toMatchObject({ current: false, week: { label: "2026-W21" } });
    expect(stale.clusters.every((c) => c.probability === null)).toBe(true);

    // weather there but the week not scored yet
    expect(townOverview(db, DARAGA, AT_NOW).clusters.every((c) => c.reason === "this week has not been scored yet")).toBe(true);

    scoreTown(db, DARAGA, AT_NOW);
    const done = townOverview(db, DARAGA, AT_NOW);
    expect(done).toMatchObject({ needsWeather: null, scores: { current: true, week: { label: "2026-W22" } } });
    expect(done.clusters).toEqual(queueFor(db, DARAGA)!.clusters);
    expect(count(db, "score_run")).toBe(2);
  });

  it("lists a barangay it cannot score with the reason, never filling it in", () => {
    const { db, officer } = setup();
    importCases(db, officer, { name: "a.csv", text: csv(DARAGA, "2026-W15") }, "SYNTHETIC"); // only 6 weeks
    scoreTown(db, DARAGA, AT_NOW);
    const queue = queueFor(db, DARAGA)!;
    expect(queue.ranked).toHaveLength(0);
    expect(queue.notScored).toHaveLength(54);
    expect(queue.notScored.every((r) => r.reason.includes("fewer than 8 weeks"))).toBe(true);
    expect(queue.clusters.length).toBeGreaterThan(0); // a cluster is still shown
  });

  it("records the last week of cases it used, not the last one imported", () => {
    const { db, officer } = setup();
    importCases(db, officer, { name: "a.csv", text: csv(DARAGA) }, "SYNTHETIC");
    expect(scoreTown(db, DARAGA, { ...AT_NOW, week: "2026-W21" })).toMatchObject({ casesTo: "2026-W19" });
    expect(queueFor(db, DARAGA)!.casesTo).toBe("2026-W19");
  });

  it("never looks past the current week", () => {
    const { db, officer } = setup();
    importCases(db, officer, { name: "a.csv", text: csv(DARAGA) }, "SYNTHETIC");
    expect(scoreTown(db, DARAGA, { ...AT_NOW, now: new Date("2026-05-27T02:00:00Z") }).week).toBe("2026-W21");
    expect(() => scoreTown(db, DARAGA, { ...AT_NOW, week: "2026-W30" })).toThrow(/not started/);
  });
});
