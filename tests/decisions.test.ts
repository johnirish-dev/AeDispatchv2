import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadBarangays, syncBarangays } from "../src/registry/barangays";
import { addOfficer } from "../src/services/accounts";
import { importCases } from "../src/services/caseImport";
import { barangayDetail, decide, decisionList, recordVisit, setStatus } from "../src/services/decisions";
import { installModel } from "../src/services/modelInstall";
import { scoreTown } from "../src/services/scoring/score";
import { loadStoredWeather } from "../src/services/weather/daily";
import { count, emptyDb } from "./helpers";

// these tests load a whole town and take several seconds on a busy laptop
vi.setConfig({ testTimeout: 30_000 });

// Made-up counts for real barangay names: SYNTHETIC. No weather is stored for the latest weeks, so
// these decisions are made from the case data alone, unless a test says otherwise.
const DARAGA = "0500503000";
const LEGAZPI = "0500506000";
const [ALCALA, ALOBO, ANISLAG] = ["0500503001", "0500503002", "0500503003"];
const barangays = loadBarangays();
const stored = loadStoredWeather();
const noWeather = { ...stored, series: new Map([...stored.series].map(([id, days]) => [id, days.filter((d) => d.date < "2026-04-01")])) };
const MODEL = fs.readFileSync(path.join(__dirname, "..", "data", "models", "SYNTHETIC_model.json"), "utf8");
/** A moment in the given ISO week of 2026 (its Thursday). */
const during = (week: number) => new Date(Date.UTC(2026, 0, 1 + (week - 1) * 7, 4));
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
const items = (db: ReturnType<typeof emptyDb>, week: number) => decisionList(db, DARAGA, at(week)).items;
const one = (db: ReturnType<typeof emptyDb>, week: number, psgc: string) => items(db, week).find((r) => r.psgc === psgc)!;

describe("decisions on the current list", () => {
  it("confirms several at once without weather, and a still recommended one keeps that decision", () => {
    const { db, officer } = setup();
    // two clusters in the weeks W18 and W19; the decision week is W21
    add(db, officer, 19, [[19, ALCALA, "Purok 2", 4], [19, ANISLAG, "Purok 1", 3]]);
    expect(items(db, 21).map((r) => [r.psgc, r.basis, r.needsDecision])).toEqual([[ALCALA, "confirmed", true], [ANISLAG, "confirmed", true]]);
    decide(db, officer, { week: label(21), psgcs: [ALCALA, ANISLAG], decision: "confirmed", reason: "" }, at(21));
    expect(items(db, 21).every((r) => r.decision?.decision === "confirmed" && !r.needsDecision)).toBe(true);
    // the next week, the same clusters are still there from the week before
    add(db, officer, 20, [[19, ALCALA, "Purok 2", 4], [19, ANISLAG, "Purok 1", 3]]);
    expect(one(db, 22, ALCALA)).toMatchObject({ since: label(21), needsDecision: false, newThisWeek: false });
    expect(count(db, "action_item")).toBe(2);
  });

  it("is decided again once it has been off the list", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "", 4]]);
    decide(db, officer, { week: label(21), psgcs: [ALCALA], decision: "confirmed", reason: "" }, at(21));
    add(db, officer, 22, [[19, ALCALA, "", 4], [22, ALCALA, "", 4]]); // gone in W23, back for W24
    expect(one(db, 24, ALCALA)).toMatchObject({ needsDecision: true, itemId: null });
    // and the first one is still there to be followed up
    expect(decisionList(db, DARAGA, at(24)).followUp).toMatchObject([{ psgc: ALCALA, since: label(21) }]);
  });

  it("decides a possible cluster again when it becomes confirmed", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[18, ALCALA, "1", 1], [19, ALCALA, "", 4]]); // reported puroks, then a total: possible
    expect(one(db, 21, ALCALA).basis).toBe("possible");
    decide(db, officer, { week: label(21), psgcs: [ALCALA], decision: "confirmed", reason: "" }, at(21));
    add(db, officer, 20, [[18, ALCALA, "1", 1], [19, ALCALA, "", 4], [20, ALCALA, "1", 3]]);
    expect(one(db, 22, ALCALA)).toMatchObject({ basis: "confirmed", needsDecision: true, itemId: null });
  });

  it("keeps the decision when a confirmed cluster drops to possible, and when it comes back", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[18, ALCALA, "1", 3], [19, ALCALA, "1", 1]]);
    expect(one(db, 21, ALCALA).basis).toBe("confirmed");
    decide(db, officer, { week: label(21), psgcs: [ALCALA], decision: "confirmed", reason: "" }, at(21));
    const { itemId } = one(db, 21, ALCALA);
    add(db, officer, 20, [[18, ALCALA, "1", 3], [19, ALCALA, "1", 1], [20, ALCALA, "", 4]]);
    expect(one(db, 22, ALCALA)).toMatchObject({ basis: "possible", newThisWeek: false, needsDecision: false, itemId });
    add(db, officer, 21, [[18, ALCALA, "1", 3], [19, ALCALA, "1", 1], [20, ALCALA, "", 4], [21, ALCALA, "1", 3]]);
    expect(one(db, 23, ALCALA)).toMatchObject({ basis: "confirmed", needsDecision: false, itemId });
  });

  it("holds the level it was decided at, not the one a team visit was recorded at", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[18, ALCALA, "1", 3], [19, ALCALA, "1", 1]]);
    recordVisit(db, officer, { week: label(21), psgc: ALCALA, visit: true, reason: "" }, at(21));
    add(db, officer, 20, [[18, ALCALA, "1", 3], [19, ALCALA, "1", 1], [20, ALCALA, "", 4]]);
    decide(db, officer, { week: label(22), psgcs: [ALCALA], decision: "confirmed", reason: "" }, at(22));
    expect(one(db, 22, ALCALA)).toMatchObject({ basis: "possible", since: label(21), visit: { visit: true } });
    add(db, officer, 21, [[18, ALCALA, "1", 3], [19, ALCALA, "1", 1], [20, ALCALA, "", 4], [21, ALCALA, "1", 3]]);
    expect(one(db, 23, ALCALA)).toMatchObject({ basis: "confirmed", needsDecision: true, itemId: null });
  });

  it("keeps a changed rejection on record, never changes a confirmation, and needs a reason", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "", 4]]);
    const input = { week: label(21), psgcs: [ALCALA] };
    expect(() => decide(db, officer, { ...input, decision: "rejected", reason: "" }, at(21))).toThrow(/reason/);
    decide(db, officer, { ...input, decision: "rejected", reason: "Already searched this week" }, at(21));
    expect(one(db, 21, ALCALA)).toMatchObject({ needsDecision: false, decision: { decision: "rejected", reason: "Already searched this week" } });
    expect(barangayDetail(db, DARAGA, ALCALA, at(21)).notice).toBeNull();
    decide(db, officer, { ...input, decision: "confirmed", reason: "" }, at(21));
    expect(one(db, 21, ALCALA).decision?.decision).toBe("confirmed");
    expect(count(db, "action_decision")).toBe(2);
    expect(() => decide(db, officer, { ...input, decision: "rejected", reason: "no" }, at(21))).toThrow(/already confirmed/);
  });

  it("records the team visit for a cluster, and the status of a confirmed action only", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "", 4]]);
    recordVisit(db, officer, { week: label(21), psgc: ALCALA, visit: false, reason: "No staff today" }, at(21));
    const row = one(db, 21, ALCALA);
    expect(row).toMatchObject({ needsDecision: true, visit: { visit: false, reason: "No staff today" } });
    expect(() => setStatus(db, officer, row.itemId!, "done")).toThrow(/confirmed/);
    decide(db, officer, { week: label(21), psgcs: [ALCALA], decision: "confirmed", reason: "" }, at(21));
    setStatus(db, officer, row.itemId!, "in_progress", during(21));
    expect(one(db, 21, ALCALA)).toMatchObject({ status: { status: "in_progress" }, visit: { visit: false } });
    expect(barangayDetail(db, DARAGA, ALCALA, at(21)).history.map((h) => h.kind).sort()).toEqual(["decision", "status", "visit"]);
  });

  it("refuses a week that is no longer current and a barangay that is not listed", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[19, ALCALA, "", 4]]);
    expect(() => decide(db, officer, { week: label(20), psgcs: [ALCALA], decision: "confirmed", reason: "" }, at(21))).toThrow(/changed/);
    expect(() => decide(db, officer, { week: label(21), psgcs: [ALCALA, ALOBO], decision: "confirmed", reason: "" }, at(21))).toThrow(/changed/);
    expect(count(db, "action_item")).toBe(0); // all or nothing
  });

  it("answers another town's barangay and recommendation as not found, both ways", () => {
    const { db, officer, other } = setup();
    const theirs = barangays.find((b) => b.townPsgc === LEGAZPI)!.psgc;
    add(db, officer, 19, [[19, ALCALA, "", 4]]);
    add(db, other, 19, [[19, theirs, "", 4]]);
    for (const [who, psgc] of [[officer, theirs], [other, ALCALA]] as const) {
      expect(() => barangayDetail(db, who.townPsgc, psgc, at(21))).toThrow(expect.objectContaining({ status: 404 }));
      expect(() => decide(db, who, { week: label(21), psgcs: [psgc], decision: "confirmed", reason: "" }, at(21))).toThrow(expect.objectContaining({ status: 404 }));
      expect(() => recordVisit(db, who, { week: label(21), psgc, visit: true, reason: "" }, at(21))).toThrow(expect.objectContaining({ status: 404 }));
    }
    decide(db, officer, { week: label(21), psgcs: [ALCALA], decision: "confirmed", reason: "" }, at(21));
    const mine = one(db, 21, ALCALA).itemId!;
    expect(() => setStatus(db, other, mine, "done")).toThrow(expect.objectContaining({ status: 404 }));
    expect(decisionList(db, LEGAZPI, at(21)).items.map((r) => r.psgc)).toEqual([theirs]);
    expect(decisionList(db, LEGAZPI, at(21)).followUp).toEqual([]);
  });

  it("gives a notice the puroks to search and no counts", () => {
    const { db, officer } = setup();
    add(db, officer, 19, [[18, ALCALA, "Purok 2", 1], [19, ALCALA, "PUROK 2", 3], [19, ALCALA, "Purok 10", 0], [19, ANISLAG, "", 4]]);
    decide(db, officer, { week: label(21), psgcs: [ALCALA, ANISLAG], decision: "confirmed", reason: "" }, at(21));
    const notice = (psgc: string) => barangayDetail(db, DARAGA, psgc, at(21)).notice!;
    expect(notice(ALCALA)).toMatchObject({ basis: "confirmed", puroks: ["PUROK 2"], wholeBarangay: false, byTotal: false, dataLabel: "SYNTHETIC" });
    expect(notice(ANISLAG)).toMatchObject({ basis: "possible", puroks: [], wholeBarangay: true, byTotal: false }); // no purok in its file: only possible
    expect(Object.keys(notice(ALCALA)).sort()).toEqual(["basis", "byCount", "byTotal", "dataLabel", "puroks", "wholeBarangay"]);
  });

  it("decides a barangay the model alone puts on the list, with its puroks and the run", () => {
    const { db, officer } = setup();
    // many cases, never 3 in one purok: no cluster, but a high score
    add(db, officer, 39, [38, 39].flatMap((w) => Array.from({ length: 12 }, (_, i): Row => [w, ALCALA, `Purok ${i + 1}`, 1])));
    scoreTown(db, DARAGA, at(41, stored));
    const row = decisionList(db, DARAGA, at(41, stored)).items.find((r) => r.psgc === ALCALA)!;
    expect(row).toMatchObject({ basis: "model", cluster: false, possibleTotal: null });
    expect(() => recordVisit(db, officer, { week: label(41), psgc: ALCALA, visit: true, reason: "" }, at(41, stored))).toThrow(/cluster only/);
    decide(db, officer, { week: label(41), psgcs: [ALCALA], decision: "confirmed", reason: "" }, at(41, stored));
    expect(db.prepare("SELECT run_id FROM action_item").pluck().get()).not.toBeNull();
    const { notice } = barangayDetail(db, DARAGA, ALCALA, at(41, stored));
    expect(notice).toMatchObject({ basis: "model", wholeBarangay: false });
    expect(notice!.puroks.slice(0, 3)).toEqual(["Purok 1", "Purok 2", "Purok 3"]);
    // once it has left the list, the notice is what was confirmed, without the score kept beside it
    const later = barangayDetail(db, DARAGA, ALCALA, at(48));
    expect(Object.keys(later.notice!).sort()).toEqual(["basis", "byCount", "byTotal", "dataLabel", "puroks", "wholeBarangay"]);
  });

  it("decides again when a barangay the model listed becomes a possible cluster", () => {
    const { db, officer } = setup();
    const spread = (w: number) => Array.from({ length: 12 }, (_, i): Row => [w, ALCALA, `Purok ${i + 1}`, 1]);
    add(db, officer, 39, [38, 39].flatMap(spread));
    scoreTown(db, DARAGA, at(41, stored));
    decide(db, officer, { week: label(41), psgcs: [ALCALA], decision: "confirmed", reason: "" }, at(41, stored));
    // a week with only a barangay total: with the purok counts before it, possibly a cluster
    add(db, officer, 40, [...[38, 39].flatMap(spread), [40, ALCALA, "", 4]]);
    scoreTown(db, DARAGA, at(42, stored));
    const row = decisionList(db, DARAGA, at(42, stored)).items.find((r) => r.psgc === ALCALA)!;
    expect(row).toMatchObject({ basis: "possible", newThisWeek: false, needsDecision: true, itemId: null });
    expect(decisionList(db, DARAGA, at(42, stored)).followUp).toMatchObject([{ psgc: ALCALA, basis: "model" }]);
    expect(barangayDetail(db, DARAGA, ALCALA, at(42, stored)).history).toMatchObject([{ kind: "decision", level: "model" }]);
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
