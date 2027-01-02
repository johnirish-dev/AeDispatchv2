import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadBarangays, syncBarangays } from "../src/registry/barangays";
import { addOfficer } from "../src/services/accounts";
import { importCases } from "../src/services/caseImport";
import { barangayDetail, markSent, recordVisit, weeklyReport } from "../src/services/decisions";
import { installModel } from "../src/services/modelInstall";
import { scoreTown } from "../src/services/scoring/score";
import { loadStoredWeather } from "../src/services/weather/daily";
import { count, emptyDb } from "./helpers";

// these tests load a whole town and take several seconds on a busy laptop
vi.setConfig({ testTimeout: 30_000 });

// Made-up counts for real barangay names: SYNTHETIC. No weather is stored for the latest weeks, so
// the report is made from the case data alone, unless a test says otherwise.
const DARAGA = "0500503000";
const LEGAZPI = "0500506000";
const [ALCALA, ALOBO, ANISLAG] = ["0500503001", "0500503002", "0500503003"];
const barangays = loadBarangays();
const stored = loadStoredWeather();
const noWeather = { ...stored, series: new Map([...stored.series].map(([id, days]) => [id, days.filter((d) => d.date < "2026-04-01")])) };
const MODEL = fs.readFileSync(path.join(__dirname, "..", "data", "models", "SYNTHETIC_model.json"), "utf8");
/** A moment in the given ISO week of 2026 (its Thursday). */
const during = (week: number) => new Date(Date.UTC(2026, 0, 8 + (week - 1) * 7, 4));
const at = (week: number, weather = noWeather) => ({ now: during(week), stored: weather, purokCounts: new Map<string, number>() });
const label = (week: number) => `2026-W${String(week).padStart(2, "0")}`;

function setup() {
  const db = emptyDb();
  syncBarangays(db, barangays);
  const officer = { id: addOfficer(db, { username: "maria", town: "Daraga", password: "a long password" }), townPsgc: DARAGA };
  const other = { id: addOfficer(db, { username: "ana", town: "City of Legazpi", password: "a long password" }), townPsgc: LEGAZPI };
  installModel(db, MODEL);
  return { db, officer, other };
}
type Row = [week: number, barangay: string, purok: string, cases: number];
/** Every barangay of the town from W10 to `last`, with the given rows. */
function add(db: ReturnType<typeof emptyDb>, officer: { id: number; townPsgc: string }, last: number, rows: Row[]) {
  const mine = barangays.filter((b) => b.townPsgc === officer.townPsgc);
  const name = new Map(mine.map((b) => [b.psgc, b.name]));
  const lines = rows.map(([w, psgc, purok, cases]) => `${label(w)},"${name.get(psgc)}",${purok},${cases}`);
  for (let w = 10; w <= last; w++) {
    for (const b of mine) if (!rows.some((r) => r[0] === w && r[1] === b.psgc)) lines.push(`${label(w)},"${b.name}",,0`);
  }
  importCases(db, officer, { name: "a.csv", text: `week,barangay,purok,cases\n${lines.join("\n")}\n` }, "SYNTHETIC", { at: during(last), confirmZero: undefined });
}
type Db = ReturnType<typeof emptyDb>;
type Who = { id: number; townPsgc: string };
const report = (db: Db, week: number, weather = noWeather) => weeklyReport(db, DARAGA, at(week, weather));
const one = (db: Db, week: number, psgc: string) => report(db, week).rows.find((r) => r.psgc === psgc)!;
const send = (db: Db, officer: Who, week: number) => markSent(db, officer, label(week), at(week));
/** Twelve cases over twelve puroks in each of the weeks: no cluster, but a high score. */
const spread = (weeks: number[], psgc: string) => weeks.flatMap((w) => Array.from({ length: 12 }, (_, i): Row => [w, psgc, `Purok ${i + 1}`, 1]));

describe("the weekly report", () => {
  it("lists confirmed clusters before possible ones, without weather and without storing anything", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "", 4], [19, ANISLAG, "Purok 1", 3]]);
    expect(report(db, 21).rows.map((r) => [r.psgc, r.basis])).toEqual([[ANISLAG, "confirmed"], [ALCALA, "possible"]]);
    expect(count(db, "action_item")).toBe(0);
  });

  it("gives a barangay total and each purok's own count, the busiest first", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "Purok 1", 4], [19, ALCALA, "Purok 2", 2], [19, ALCALA, "Purok 3", 3]]);
    // the 2 is below the smallest count that may be shown, so it is listed without its number
    expect(one(db, 21, ALCALA)).toMatchObject({ cases: 9, puroks: [{ name: "Purok 1", cases: 4 }, { name: "Purok 3", cases: 3 }, { name: "Purok 2", cases: null }] });
    expect(Object.keys(one(db, 21, ALCALA)).sort()).toEqual(["basis", "cases", "level", "name", "psgc", "puroks"]);
  });

  it("never carries a small count", () => {
    const { db, officer } = setup();
    // high in the weeks before, then 2 cases in the two latest known ones: listed by the model, number hidden
    const many = [38, 39].flatMap((w) => Array.from({ length: 40 }, (_, i): Row => [w, ALOBO, `Purok ${i + 1}`, 1]));
    add(db, officer, 41, [...many, [40, ALOBO, "Purok 1", 1], [41, ALOBO, "Purok 1", 1]]);
    scoreTown(db, DARAGA, at(43, stored));
    const { rows } = report(db, 43, stored);
    expect(rows.find((r) => r.psgc === ALOBO)).toMatchObject({ cases: null });
    expect(rows.find((r) => r.psgc === ALOBO)!.puroks).toEqual([{ name: "Purok 1", cases: null }]);
    for (const row of rows) for (const n of [row.cases, ...row.puroks.map((p) => p.cases)]) expect(n === null || n >= 3).toBe(true);
  });

  it("keeps what was sent on record once it has left the list", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "", 4], [19, ANISLAG, "Purok 1", 3]]);
    send(db, officer, 21);
    send(db, officer, 21); // sending again records nothing new
    expect(count(db, "action_status")).toBe(2);
    add(db, officer, 22, [[19, ALCALA, "", 4], [19, ANISLAG, "Purok 1", 3]]);
    expect(report(db, 24).rows.map((r) => r.psgc)).not.toContain(ALCALA);
    expect(barangayDetail(db, DARAGA, ALCALA, at(24)).notice).toMatchObject({ basis: "possible" });
  });

  it("makes a new item when a possible cluster becomes confirmed", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[18, ALCALA, "1", 1], [19, ALCALA, "", 4]]);
    send(db, officer, 21);
    add(db, officer, 20, [[18, ALCALA, "1", 1], [19, ALCALA, "", 4], [20, ALCALA, "1", 3]]);
    expect(barangayDetail(db, DARAGA, ALCALA, at(22)).row).toMatchObject({ basis: "confirmed", itemId: null });
  });

  it("gives every listed barangay a notice with puroks and no counts", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[18, ALCALA, "Purok 2", 1], [19, ALCALA, "PUROK 2", 3], [19, ALCALA, "Purok 10", 0], [19, ANISLAG, "", 4]]);
    const notice = (psgc: string) => barangayDetail(db, DARAGA, psgc, at(21)).notice!;
    expect(notice(ALCALA)).toMatchObject({ basis: "confirmed", puroks: ["PUROK 2"], wholeBarangay: false, byTotal: false, dataLabel: "SYNTHETIC" });
    expect(notice(ANISLAG)).toMatchObject({ basis: "possible", puroks: [], wholeBarangay: true });
    expect(Object.keys(notice(ALCALA)).sort()).toEqual(["basis", "byCount", "byTotal", "dataLabel", "puroks", "wholeBarangay"]);
    expect(barangayDetail(db, DARAGA, ALOBO, at(21)).notice).toBeNull(); // not listed
  });

  it("records the team visit for a cluster", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "", 4]]);
    recordVisit(db, officer, { week: label(21), psgc: ALCALA, visit: false, reason: "No staff today" }, at(21));
    expect(barangayDetail(db, DARAGA, ALCALA, at(21)).row).toMatchObject({ visit: { visit: false, reason: "No staff today" } });
  });

  it("keeps an old confirmation in the record", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "", 4]]);
    send(db, officer, 21);
    db.prepare("INSERT INTO action_decision (item_id, decision, reason, officer_id, at) SELECT id, 'confirmed', '', ?, created_at FROM action_item").run(officer.id);
    expect(barangayDetail(db, DARAGA, ALCALA, at(21)).history.map((h) => h.kind).sort()).toEqual(["decision", "status"]);
  });

  it("refuses a week that is no longer current and a barangay that is not listed", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "", 4]]);
    expect(() => markSent(db, officer, label(20), at(21))).toThrow(/changed/);
    expect(() => recordVisit(db, officer, { week: label(21), psgc: ALOBO, visit: true, reason: "" }, at(21))).toThrow(/changed/);
    expect(count(db, "action_item")).toBe(0);
  });

  it("answers another town's barangay and record as not found, both ways", () => {
    const { db, officer, other } = setup();
    const theirs = barangays.find((b) => b.townPsgc === LEGAZPI)!.psgc;
    add(db, officer, 19, [[19, ALCALA, "", 4]]);
    add(db, other, 19, [[19, theirs, "", 4]]);
    for (const [who, psgc] of [[officer, theirs], [other, ALCALA]] as const) {
      expect(() => barangayDetail(db, who.townPsgc, psgc, at(21))).toThrow(expect.objectContaining({ status: 404 }));
      expect(() => recordVisit(db, who, { week: label(21), psgc, visit: true, reason: "" }, at(21))).toThrow(expect.objectContaining({ status: 404 }));
    }
    expect(weeklyReport(db, LEGAZPI, at(21)).rows.map((r) => r.psgc)).toEqual([theirs]);
  });

  it("lists a barangay the model alone puts there, and takes a team visit for a cluster only", () => {
    const { db, officer } = setup();
    add(db, officer, 39, spread([38, 39], ALCALA));
    scoreTown(db, DARAGA, at(41, stored));
    expect(report(db, 41, stored).rows.find((r) => r.psgc === ALCALA)).toMatchObject({ basis: "model", cases: 24 });
    expect(() => recordVisit(db, officer, { week: label(41), psgc: ALCALA, visit: true, reason: "" }, at(41, stored))).toThrow(/cluster only/);
    markSent(db, officer, label(41), at(41, stored));
    expect(db.prepare("SELECT run_id FROM action_item").pluck().get()).not.toBeNull();
    // once it has left the list, the notice is what was recorded, without the score kept beside it
    const later = barangayDetail(db, DARAGA, ALCALA, at(48));
    expect(Object.keys(later.notice!).sort()).toEqual(["basis", "byCount", "byTotal", "dataLabel", "puroks", "wholeBarangay"]);
  });

  it("explains a scored barangay with the run's own model", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "", 4]]);
    expect(barangayDetail(db, DARAGA, ALCALA, at(21, stored)).explanation).toBeNull(); // reading stores nothing
    scoreTown(db, DARAGA, at(21, stored));
    const detail = barangayDetail(db, DARAGA, ALCALA, at(21, stored));
    expect(detail.explanation!.factors).toHaveLength(12);
    expect(detail.evidence).toMatchObject({ puroks: [] });
    expect(detail.evidence!.weeks.map((w) => w.cases)).toEqual([0, 0, 0, 0, 0, 4]);
    expect(count(db, "score_run")).toBe(1);
  });
});
