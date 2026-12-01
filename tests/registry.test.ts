import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listBarangays, loadBarangays, syncBarangays } from "../src/registry/barangays";
import { readTable } from "../src/registry/files";
import { NameMapper, UnmappedNamesError, loadAliases, nameKey } from "../src/registry/names";
import { WeekCalendar, checkCalendar } from "../src/registry/weekCalendar";
import { emptyDb } from "./helpers";

const SHARED = path.join(process.cwd(), "tests", "fixtures", "shared");
const shared = (name: string, columns: string[]) => readTable(path.join(SHARED, name), columns);

function tempCopy(text: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "registry-")), "barangays.csv");
  fs.writeFileSync(file, text, "utf8");
  return file;
}

describe("barangay registry file", () => {
  const rows = loadBarangays();

  it("has 54 barangays with unique 10-digit PSGC codes kept as text", () => {
    expect(rows).toHaveLength(54);
    expect(new Set(rows.map((b) => b.psgc)).size).toBe(54);
    for (const b of rows) expect(b.psgc).toMatch(/^0500503\d{3}$/);
    expect(rows[0].psgc).toBe("0500503001");
  });

  it("totals the 2020 census and keeps the sources", () => {
    expect(rows.reduce((s, b) => s + b.population, 0)).toBe(133_893);
    expect(new Set(rows.map((b) => b.populationYear))).toEqual(new Set([2020]));
    for (const b of rows) {
      expect(b.areaKm2).toBeGreaterThan(0);
      expect(b.populationSource).toContain("PSA 2020");
      expect(b.areaSource).toContain("area_crs");
    }
  });

  it("keeps accented names", () => {
    expect(rows.find((b) => b.psgc === "0500503050")!.name).toBe("San Vicente Pequeño");
  });

  it("refuses a code that lost its leading zero, and a missing population", () => {
    const text = fs.readFileSync(path.join(process.cwd(), "data", "registry", "barangays.csv"), "utf8");
    expect(() => loadBarangays(tempCopy(text.replace("\n0500503001,", "\n500503001,")))).toThrow(/not a 10-digit PSGC/);
    expect(() => loadBarangays(tempCopy(text.replace(",3190,2020,", ",,2020,")))).toThrow(/not a positive whole number/);
    expect(() => loadBarangays(tempCopy(text.replace("0500503001,Alcala,13.17516,", "0500503001,Alcala,,")))).toThrow(/not a number/);
    const lines = text.trimEnd().split("\n");
    expect(() => loadBarangays(tempCopy(lines.slice(0, -1).join("\n") + "\n"))).toThrow(/53 barangays, expected 54/);
  });
});

describe("barangay table in the database", () => {
  it("is filled from the file, and a second sync changes nothing", () => {
    const db = emptyDb();
    const rows = loadBarangays();
    expect(syncBarangays(db, rows)).toEqual({ added: 54, updated: 0 });
    expect(syncBarangays(db, rows)).toEqual({ added: 0, updated: 0 });
    const stored = listBarangays(db);
    expect(stored).toEqual(rows);
    expect(typeof stored[0].psgc).toBe("string");
    expect(stored[0].psgc).toBe("0500503001");
  });

  it("updates a changed barangay", () => {
    const db = emptyDb();
    const rows = loadBarangays();
    syncBarangays(db, rows);
    const changed = rows.map((b) => (b.psgc === "0500503001" ? { ...b, population: 3200 } : b));
    expect(syncBarangays(db, changed)).toEqual({ added: 0, updated: 1 });
    expect(listBarangays(db)[0].population).toBe(3200);
  });

  it("stops, changing nothing, when the database has a barangay the file does not list", () => {
    const db = emptyDb();
    const rows = loadBarangays();
    syncBarangays(db, rows);
    expect(() => syncBarangays(db, rows.slice(1))).toThrow(/0500503001/);
    expect(listBarangays(db)).toHaveLength(54);
  });

  it("refuses a code that is not 10 digits", () => {
    const db = emptyDb();
    const b = loadBarangays()[0];
    expect(() => syncBarangays(db, [{ ...b, psgc: "500503001" }])).toThrow(/CHECK/);
    expect(() => syncBarangays(db, [{ ...b, psgc: "PH05005030" }])).toThrow(/CHECK/);
  });
});

describe("name to PSGC mapping", () => {
  const rows = loadBarangays();
  const mapper = new NameMapper(new Map(rows.map((b) => [b.psgc, b.name])), loadAliases());

  it("maps every official name to its own code, and the keys are unique", () => {
    for (const b of rows) expect(mapper.map(b.name)).toBe(b.psgc);
    expect(new Set(rows.map((b) => nameKey(b.name))).size).toBe(54);
  });

  it.each(shared("names.csv", ["input", "expected_psgc"]))("shared fixture: %j", ({ input, expected_psgc }) => {
    if (expected_psgc === "ERROR") expect(() => mapper.map(input)).toThrow(UnmappedNamesError);
    else expect(mapper.map(input)).toBe(expected_psgc);
  });

  it("lists every unmapped name at once", () => {
    try {
      mapper.mapAll(["Alcala", "Nowhere", "Sagpon", "Elsewhere", "Nowhere"]);
      expect.unreachable();
    } catch (err) {
      expect((err as UnmappedNamesError).names).toEqual(["Elsewhere", "Nowhere"]);
    }
    expect(mapper.mapAll(["Alcala", "Dist. 1"])).toEqual(["0500503001", "0500503034"]);
  });

  it("refuses aliases that point nowhere or collide, and official names with the same key", () => {
    const two = new Map([["0500503001", "Alcala"], ["0500503002", "Alobo"]]);
    expect(() => new NameMapper(two, [{ alias: "Old", psgc: "0500503999", source: "t" }])).toThrow(/unknown PSGC/);
    expect(() => new NameMapper(two, [{ alias: "ALOBO", psgc: "0500503001", source: "t" }])).toThrow(/collides/);
    expect(() => new NameMapper(new Map([["0500503001", "Mi-isi"], ["0500503002", "Miisi"]]))).toThrow(/same key/);
  });
});

describe("week calendar (PROVISIONAL)", () => {
  const calendar = WeekCalendar.load();

  it("is one unbroken run of Monday-to-Sunday weeks, all marked PROVISIONAL", () => {
    expect(calendar.weeks.length).toBeGreaterThan(1000);
    for (const w of calendar.weeks) {
      expect(new Date(`${w.start}T00:00:00Z`).getUTCDay()).toBe(1);
      expect(w.status).toBe("PROVISIONAL");
    }
  });

  it.each(shared("calendar.csv", ["date", "expected_week"]))("shared fixture: $date", ({ date, expected_week }) => {
    if (expected_week === "ERROR") expect(() => calendar.weekOf(date)).toThrow(/outside/);
    else expect(calendar.weekOf(date).label).toBe(expected_week);
  });

  it("looks weeks up by label, and refuses broken tables", () => {
    expect(calendar.week("2026-W45").start).toBe("2026-11-02");
    expect(() => calendar.week("2026-W54")).toThrow();
    const [a, b, c] = calendar.weeks;
    expect(() => checkCalendar([a, c])).toThrow(/gap or overlap/);
    expect(() => checkCalendar([a, { ...b, end: c.end }])).toThrow(/not 7 days/);
    expect(() => checkCalendar([a, { ...b, label: a.label }])).toThrow(/twice/);
  });
});
