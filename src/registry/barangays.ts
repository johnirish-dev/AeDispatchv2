// The barangay registry: read from data/registry/barangays.csv (built by model/build_registry.py)
// and copied into the database. PSGC codes stay 10-digit text everywhere.

import type { Db } from "../db/connection";
import { BARANGAYS_FILE, readTable } from "./files";
import { Town, loadTowns, townOf } from "./towns";

export const BARANGAY_COLUMNS = ["psgc", "name", "lat", "lon", "area_km2", "area_source", "population", "population_year", "population_source", "town_psgc", "town"] as const;

export interface Barangay {
  psgc: string;
  name: string;
  lat: number;
  lon: number;
  areaKm2: number;
  areaSource: string;
  population: number;
  populationYear: number;
  populationSource: string;
  townPsgc: string;
  town: string;
}

export const isPsgc = (code: string) => /^\d{10}$/.test(code);

/** The registry, checked against the town list: every barangay's town is listed, with its expected number and population. */
export function loadBarangays(file: string = BARANGAYS_FILE, towns: Town[] = loadTowns()): Barangay[] {
  const problems: string[] = [];
  const rows: Barangay[] = [];
  readTable(file, BARANGAY_COLUMNS).forEach((r, i) => {
    const line = i + 2;
    const nums = [r.lat, r.lon, r.area_km2].map(Number);
    if (!isPsgc(r.psgc)) return void problems.push(`line ${line}: "${r.psgc}" is not a 10-digit PSGC code`);
    if (!/^\d+$/.test(r.population) || Number(r.population) <= 0) return void problems.push(`line ${line}: population "${r.population}" is not a positive whole number`);
    if (r.population_year === "" || !/^\d{4}$/.test(r.population_year)) return void problems.push(`line ${line}: population year "${r.population_year}" is not a year`);
    // Number("") is 0, so an empty cell must be caught before it passes as a number.
    if (nums.some((n) => !Number.isFinite(n)) || [r.lat, r.lon, r.area_km2].some((v) => v.trim() === "")) return void problems.push(`line ${line}: area or centroid is not a number`);
    if (nums[2] <= 0) problems.push(`line ${line}: area must be more than 0`);
    if (r.name.trim() === "") problems.push(`line ${line}: name is empty`);
    if (r.town_psgc !== townOf(r.psgc)) problems.push(`line ${line}: town code "${r.town_psgc}" does not match the barangay code ${r.psgc}`);
    rows.push({
      psgc: r.psgc,
      name: r.name,
      lat: nums[0],
      lon: nums[1],
      areaKm2: nums[2],
      areaSource: r.area_source,
      population: Number(r.population),
      populationYear: Number(r.population_year),
      populationSource: r.population_source,
      townPsgc: r.town_psgc,
      town: r.town,
    });
  });
  if (new Set(rows.map((b) => b.psgc)).size !== rows.length) problems.push("a PSGC code appears twice");
  if (problems.length === 0) {
    const listed = new Set(towns.map((t) => t.psgc));
    for (const code of new Set(rows.map((b) => b.townPsgc))) if (!listed.has(code)) problems.push(`town ${code} is not in towns.csv`);
    for (const t of towns) {
      const mine = rows.filter((b) => b.townPsgc === t.psgc);
      const population = mine.reduce((sum, b) => sum + b.population, 0);
      if (mine.length !== t.expectedBarangays) problems.push(`${t.name}: ${mine.length} barangays, expected ${t.expectedBarangays}`);
      else if (population !== t.expectedPopulation) problems.push(`${t.name}: total population ${population}, expected ${t.expectedPopulation}`);
    }
  }
  if (problems.length > 0) throw new Error(`${problems.length} problem(s) in the barangay registry: ${problems.join("; ")}`);
  return rows;
}

/**
 * Copies the registry into the database: new barangays are added and changed ones updated.
 * A barangay in the database that the file no longer lists stops the sync instead of being deleted.
 */
export function syncBarangays(db: Db, rows: readonly Barangay[]): { added: number; updated: number } {
  const inFile = new Set(rows.map((b) => b.psgc));
  const stale = (db.prepare("SELECT psgc FROM barangay ORDER BY psgc").all() as { psgc: string }[]).map((r) => r.psgc).filter((p) => !inFile.has(p));
  if (stale.length > 0) throw new Error(`The database has barangays the registry file does not list: ${stale.join(", ")}. Nothing was changed.`);

  const find = db.prepare("SELECT * FROM barangay WHERE psgc = ?");
  const upsert = db.prepare(`
    INSERT INTO barangay (psgc, name, lat, lon, area_km2, area_source, population, population_year, population_source, town_psgc, town)
    VALUES (@psgc, @name, @lat, @lon, @areaKm2, @areaSource, @population, @populationYear, @populationSource, @townPsgc, @town)
    ON CONFLICT(psgc) DO UPDATE SET
      name = excluded.name, lat = excluded.lat, lon = excluded.lon, area_km2 = excluded.area_km2, area_source = excluded.area_source,
      population = excluded.population, population_year = excluded.population_year, population_source = excluded.population_source,
      town_psgc = excluded.town_psgc, town = excluded.town,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
  let added = 0;
  let updated = 0;
  db.transaction(() => {
    for (const b of rows) {
      const old = find.get(b.psgc) as Record<string, unknown> | undefined;
      const same =
        old &&
        old.name === b.name && old.lat === b.lat && old.lon === b.lon && old.area_km2 === b.areaKm2 && old.area_source === b.areaSource &&
        old.population === b.population && old.population_year === b.populationYear && old.population_source === b.populationSource &&
        old.town_psgc === b.townPsgc && old.town === b.town;
      if (same) continue;
      upsert.run(b);
      if (old) updated++;
      else added++;
    }
  })();
  return { added, updated };
}

export function listBarangays(db: Db): Barangay[] {
  const rows = db.prepare("SELECT * FROM barangay ORDER BY psgc").all() as {
    psgc: string; name: string; lat: number; lon: number; area_km2: number; area_source: string; population: number; population_year: number; population_source: string; town_psgc: string; town: string;
  }[];
  return rows.map((r) => ({
    psgc: r.psgc, name: r.name, lat: r.lat, lon: r.lon, areaKm2: r.area_km2, areaSource: r.area_source,
    population: r.population, populationYear: r.population_year, populationSource: r.population_source, townPsgc: r.town_psgc, town: r.town,
  }));
}
