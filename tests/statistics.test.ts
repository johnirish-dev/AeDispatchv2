import { describe, expect, it, vi } from "vitest";
import { loadBarangays, syncBarangays } from "../src/registry/barangays";
import { addOfficer } from "../src/services/accounts";
import { importCases } from "../src/services/caseImport";
import { statusOf, thresholds, townStatistics } from "../src/services/statistics";
import { emptyDb } from "./helpers";

vi.setConfig({ testTimeout: 30_000 });

// Made-up counts for real barangay names: SYNTHETIC.
const DARAGA = "0500503000";
const ALCALA = "0500503001";

function town(rows: [week: string, cases: number, barangay?: string][]) {
  const db = emptyDb();
  syncBarangays(db, loadBarangays());
  const officer = { id: addOfficer(db, { username: "maria", town: "Daraga", password: "a long password" }), townPsgc: DARAGA };
  const name = new Map(loadBarangays().map((b) => [b.psgc, b.name]));
  const lines = rows.map(([week, cases, psgc = ALCALA]) => `${week},"${name.get(psgc)}",,${cases}`);
  importCases(db, officer, { name: "a.csv", text: `week,barangay,purok,cases\n${lines.join("\n")}\n` }, "SYNTHETIC", { at: new Date("2026-12-01T00:00:00Z"), confirmZero: undefined });
  return db;
}

describe("case statistics", () => {
  it("takes the sample SD, as the province's table does", () => {
    // made-up values: the sample SD is 15.81 (the population SD would be 14.14)
    const lines = thresholds([10, 20, 30, 40, 50])!;
    expect([lines.mean, lines.sd, lines.alert, lines.epidemic].map((v) => v.toFixed(2))).toEqual(["30.00", "15.81", "45.81", "61.62"]);
    expect([45, 46, 62].map((v) => statusOf(v, lines))).toEqual(["below_alert", "above_alert", "above_epidemic"]);
    expect(thresholds([17])).toBeNull();
  });

  it("compares this year with the full years before it, by week and by barangay", () => {
    const db = town([["2023-W01", 1], ["2024-W01", 3], ["2025-W01", 5], ["2025-W53", 0], ["2026-W01", 20], ["2026-W02", 1]]);
    const stats = townStatistics(db, DARAGA);
    expect(stats).toMatchObject({ year: 2026, earlier: [2023, 2024, 2025], years: [2023, 2024, 2025, 2026] });
    expect(stats.weeks![0]).toEqual({ week: 1, cases: 20, previous: 5, alert: 5, epidemic: 7 });
    expect(stats.weeks![2].cases).toBeNull();
    expect(stats.barangays![0]).toMatchObject({ psgc: ALCALA, totals: [1, 3, 5, 21], mean: 3, sd: 2, status: "above_epidemic" });
    // as on the province's table, the town's SD is the barangays' SDs added up
    expect(stats.town).toMatchObject({ totals: [1, 3, 5, 21], mean: 3, sd: 2, alert: 5, epidemic: 7, status: "above_epidemic" });
    expect(stats.barangays![1]).toMatchObject({ totals: [0, 0, 0, 0], status: "below_alert" });
  });

  it("leaves a part year out, and gives no lines with fewer than two full years", () => {
    const stats = townStatistics(town([["2024-W20", 4], ["2025-W53", 2], ["2026-W02", 1]]), DARAGA);
    expect(stats.earlier).toEqual([2025]);
    expect(stats.weeks![0]).toMatchObject({ alert: null, epidemic: null });
    expect(stats.town!.status).toBeNull();
  });

  it("adds the barangays' SDs for the town line, not the SD of the town's totals", () => {
    // two barangays whose ups and downs cancel: the town is 10 every year, yet each varies
    const ALOBO = "0500503002";
    const db = town([["2024-W01", 0], ["2025-W01", 10], ["2026-W01", 0], ["2024-W01", 10, ALOBO], ["2025-W01", 0, ALOBO], ["2026-W01", 0, ALOBO]]);
    const { town: total, barangays } = townStatistics(db, DARAGA);
    expect(total!.mean).toBe(10);
    expect(total!.sd).toBeCloseTo(barangays!.reduce((sum, row) => sum + row.sd!, 0), 10);
    expect(total!.sd).toBeGreaterThan(0);
  });

  it("shows a new case file at once, although the rows of the last one were kept", () => {
    const db = town([["2025-W01", 5], ["2026-W01", 2]]);
    expect(townStatistics(db, DARAGA).weeks![0].cases).toBe(2);
    const officer = { id: 1, townPsgc: DARAGA };
    const text = `week,barangay,purok,cases\n2026-W01,"${loadBarangays().find((b) => b.psgc === ALCALA)!.name}",,9\n`;
    importCases(db, officer, { name: "b.csv", text }, "SYNTHETIC", { at: new Date("2026-12-02T00:00:00Z"), confirmZero: undefined });
    expect(townStatistics(db, DARAGA).weeks![0].cases).toBe(9);
  });

  it("answers a town with no cases", () => {
    const db = emptyDb();
    syncBarangays(db, loadBarangays());
    expect(townStatistics(db, DARAGA)).toEqual({ dataLabel: null, year: null });
  });
});
