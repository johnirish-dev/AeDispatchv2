import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listBarangays, loadBarangays, syncBarangays } from "../src/registry/barangays";
import { readTable } from "../src/registry/files";
import { NameMapper, TownNames, UnmappedNamesError, loadAliases, nameKey } from "../src/registry/names";
import { PUROK_COUNTS_FILE, loadPurokCounts } from "../src/registry/puroks";
import { loadTowns, townOf } from "../src/registry/towns";
import { WeekCalendar, checkCalendar } from "../src/registry/weekCalendar";
import { emptyDb } from "./helpers";

const SHARED = path.join(process.cwd(), "tests", "fixtures", "shared");
const shared = (name: string, columns: string[]) => readTable(path.join(SHARED, name), columns);

function tempCopy(text: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "registry-")), "barangays.csv");
  fs.writeFileSync(file, text, "utf8");
  return file;
}

const DARAGA = "0500503000";
const LEGAZPI = "0500506000";

describe("barangay registry file", () => {
  const rows = loadBarangays();
  const towns = loadTowns();

  it("has each listed town's barangays and 2020 population, with 10-digit PSGC codes kept as text", () => {
    expect(towns.map((t) => [t.psgc, t.expectedBarangays, t.expectedPopulation])).toEqual([[DARAGA, 54, 133_893], [LEGAZPI, 70, 209_533]]);
    expect(rows).toHaveLength(towns.reduce((sum, t) => sum + t.expectedBarangays, 0));
    expect(new Set(rows.map((b) => b.psgc)).size).toBe(rows.length);
    for (const t of towns) {
      const mine = rows.filter((b) => b.townPsgc === t.psgc);
      expect(mine).toHaveLength(t.expectedBarangays);
      expect(mine.reduce((sum, b) => sum + b.population, 0)).toBe(t.expectedPopulation);
      for (const b of mine) expect(townOf(b.psgc)).toBe(t.psgc);
    }
    expect(rows[0].psgc).toBe("0500503001");
  });

  it("keeps the sources and accented names, and the team's weekly visit ceiling with its status", () => {
    expect(new Set(rows.map((b) => b.populationYear))).toEqual(new Set([2020]));
    for (const b of rows) {
      expect(b.areaKm2).toBeGreaterThan(0);
      expect(b.populationSource).toContain("PSA 2020");
      expect(b.areaSource).toContain("area_crs");
    }
    expect(rows.find((b) => b.psgc === "0500503050")!.name).toBe("San Vicente Pequeño");
    expect(towns.map((t) => [t.teamVisitsPerWeekMax, t.teamVisitsStatus])).toEqual([[5, "PROVISIONAL"], [5, "assumed, not confirmed"]]);
  });

  it("refuses a code that lost its leading zero, a missing value, and a town that is short", () => {
    const text = fs.readFileSync(path.join(process.cwd(), "data", "registry", "barangays.csv"), "utf8");
    expect(() => loadBarangays(tempCopy(text.replace("\n0500503001,", "\n500503001,")))).toThrow(/not a 10-digit PSGC/);
    expect(() => loadBarangays(tempCopy(text.replace(",3190,2020,", ",,2020,")))).toThrow(/not a positive whole number/);
    expect(() => loadBarangays(tempCopy(text.replace("0500503001,Alcala,13.17516,", "0500503001,Alcala,,")))).toThrow(/not a number/);
    const lines = text.trimEnd().split("\n");
    expect(() => loadBarangays(tempCopy(lines.slice(0, -1).join("\n") + "\n"))).toThrow(/City of Legazpi: 69 barangays, expected 70/);
  });

  it("works with a single town", () => {
    const text = fs.readFileSync(path.join(process.cwd(), "data", "registry", "barangays.csv"), "utf8").trimEnd().split("\n");
    for (const town of towns) {
      const only = [text[0], ...text.slice(1).filter((l) => l.startsWith(town.psgc.slice(0, 7)))].join("\n") + "\n";
      expect(loadBarangays(tempCopy(only), [town])).toHaveLength(town.expectedBarangays);
    }
  });
});

describe("barangay table in the database", () => {
  it("is filled from the file, and a second sync changes nothing", () => {
    const db = emptyDb();
    const rows = loadBarangays();
    expect(syncBarangays(db, rows)).toEqual({ added: 124, updated: 0 });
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
    expect(listBarangays(db)).toHaveLength(124);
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
  const names = new TownNames(rows, loadAliases());

  it("maps every official name to its own code within its town", () => {
    for (const b of rows) expect(names.map(b.name, b.townPsgc)).toBe(b.psgc);
    for (const town of loadTowns()) {
      const mine = rows.filter((b) => b.townPsgc === town.psgc);
      expect(new Set(mine.map((b) => nameKey(b.name))).size).toBe(mine.length);
    }
  });

  it.each(shared("names.csv", ["town", "input", "expected_psgc"]))("shared fixture: %j", ({ town, input, expected_psgc }) => {
    if (expected_psgc === "ERROR") expect(() => names.map(input, town)).toThrow(UnmappedNamesError);
    else expect(names.map(input, town)).toBe(expected_psgc);
  });

  it("never takes a name from the other town, and needs the town when there are two", () => {
    expect(names.map("Bagumbayan", DARAGA)).not.toBe(names.map("Bagumbayan", LEGAZPI));
    expect(() => names.lookup("Bagumbayan")).toThrow(/without its town/);
    expect(new TownNames(rows.filter((b) => b.townPsgc === DARAGA)).map("Bagumbayan")).toBe("0500503004");
  });

  it("lists every unmapped name at once", () => {
    const mine = rows.filter((b) => b.townPsgc === DARAGA);
    const mapper = new NameMapper(new Map(mine.map((b) => [b.psgc, b.name])), loadAliases().filter((a) => townOf(a.psgc) === DARAGA));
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

  it("is one unbroken run of Sunday-to-Saturday weeks, all marked PROVISIONAL", () => {
    expect(calendar.weeks.length).toBeGreaterThan(1000);
    for (const w of calendar.weeks) {
      expect(new Date(`${w.start}T00:00:00Z`).getUTCDay()).toBe(0);
      expect(w.status).toBe("PROVISIONAL");
    }
  });

  it.each(shared("calendar.csv", ["date", "expected_week"]))("shared fixture: $date", ({ date, expected_week }) => {
    if (expected_week === "ERROR") expect(() => calendar.weekOf(date)).toThrow(/outside/);
    else expect(calendar.weekOf(date).label).toBe(expected_week);
  });

  it("looks weeks up by label, and refuses broken tables", () => {
    expect(calendar.week("2026-W45").start).toBe("2026-11-08");
    expect(() => calendar.week("2026-W54")).toThrow();
    const [a, b, c] = calendar.weeks;
    expect(() => checkCalendar([a, c])).toThrow(/gap or overlap/);
    expect(() => checkCalendar([a, { ...b, end: c.end }])).toThrow(/not 7 days/);
    expect(() => checkCalendar([a, { ...b, label: a.label }])).toThrow(/twice/);
  });
});

describe("the purok counts", () => {
  it("lists every barangay once and loads", () => {
    const codes = loadBarangays().map((b) => b.psgc);
    expect(readTable(PUROK_COUNTS_FILE, ["psgc", "name", "purok_count", "source"]).map((r) => r.psgc)).toEqual(codes);
    expect([...loadPurokCounts().keys()].every((p) => codes.includes(p))).toBe(true);
  });

  it("takes a count only with its source", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "puroks-")), "barangay_puroks.csv");
    const read = (row: string) => (fs.writeFileSync(file, `psgc,name,purok_count,source\n${row}\n`), loadPurokCounts(file));
    expect([...read("0500503001,Alcala,7,barangay office")]).toEqual([["0500503001", 7]]);
    for (const bad of ["0500503001,Alcala,7,", "0500503001,Alcala,,office", "0500503001,Alcala,0,office"]) {
      expect(() => read(bad)).toThrow(/problem/);
    }
  });
});
