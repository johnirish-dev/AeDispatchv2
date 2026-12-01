// The barangay registry: read from data/registry/barangays.csv (built by model/build_registry.py)
// and copied into the database. PSGC codes stay 10-digit text everywhere.

import type { Db } from "../db/connection";
import { BARANGAYS_FILE, readTable } from "./files";

export const EXPECTED_BARANGAYS = 54;
export const BARANGAY_COLUMNS = ["psgc", "name", "lat", "lon", "area_km2", "area_source", "population", "population_year", "population_source"] as const;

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
}

export const isPsgc = (code: string) => /^\d{10}$/.test(code);

export function loadBarangays(file: string = BARANGAYS_FILE, expectedCount: number = EXPECTED_BARANGAYS): Barangay[] {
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
    });
  });
  if (new Set(rows.map((b) => b.psgc)).size !== rows.length) problems.push("a PSGC code appears twice");
  if (problems.length === 0 && rows.length !== expectedCount) problems.push(`${rows.length} barangays, expected ${expectedCount}`);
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
    INSERT INTO barangay (psgc, name, lat, lon, area_km2, area_source, population, population_year, population_source)
    VALUES (@psgc, @name, @lat, @lon, @areaKm2, @areaSource, @population, @populationYear, @populationSource)
    ON CONFLICT(psgc) DO UPDATE SET
      name = excluded.name, lat = excluded.lat, lon = excluded.lon, area_km2 = excluded.area_km2, area_source = excluded.area_source,
      population = excluded.population, population_year = excluded.population_year, population_source = excluded.population_source,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
  let added = 0;
  let updated = 0;
  db.transaction(() => {
    for (const b of rows) {
      const old = find.get(b.psgc) as Record<string, unknown> | undefined;
      const same =
        old &&
        old.name === b.name && old.lat === b.lat && old.lon === b.lon && old.area_km2 === b.areaKm2 && old.area_source === b.areaSource &&
        old.population === b.population && old.population_year === b.populationYear && old.population_source === b.populationSource;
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
    psgc: string; name: string; lat: number; lon: number; area_km2: number; area_source: string; population: number; population_year: number; population_source: string;
  }[];
  return rows.map((r) => ({
    psgc: r.psgc, name: r.name, lat: r.lat, lon: r.lon, areaKm2: r.area_km2, areaSource: r.area_source,
    population: r.population, populationYear: r.population_year, populationSource: r.population_source,
  }));
}
