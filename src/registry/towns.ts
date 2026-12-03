// The towns (cities and municipalities) the project knows: data/registry/towns.csv.
// Nothing may assume a particular town. A barangay's town follows from its PSGC code:
// the first seven digits, then "000".

import { TOWNS_FILE, readTable } from "./files";

export const TOWN_COLUMNS = [
  "psgc", "name", "other_names", "expected_barangays", "expected_population", "expected_source",
  "boundary_file", "boundary_sha256", "barangays_inspected_per_week", "neighbour_tolerance_m",
] as const;

export interface Town {
  psgc: string;
  name: string;
  otherNames: string[];
  expectedBarangays: number;
  expectedPopulation: number;
  /** Inspector capacity; null until the health office says. */
  barangaysInspectedPerWeek: number | null;
}

export const townOf = (barangayPsgc: string) => `${barangayPsgc.slice(0, 7)}000`;

export function loadTowns(file: string = TOWNS_FILE): Town[] {
  const problems: string[] = [];
  const towns: Town[] = [];
  readTable(file, TOWN_COLUMNS).forEach((r, i) => {
    const line = i + 2;
    if (!/^\d{7}000$/.test(r.psgc)) return void problems.push(`line ${line}: "${r.psgc}" is not a 10-digit town PSGC code`);
    if (!/^\d+$/.test(r.expected_barangays) || !/^\d+$/.test(r.expected_population)) return void problems.push(`line ${line}: expected counts must be whole numbers`);
    const capacity = r.barangays_inspected_per_week.trim();
    if (capacity !== "" && !/^[1-9]\d*$/.test(capacity)) return void problems.push(`line ${line}: barangays_inspected_per_week must be empty or a positive whole number`);
    towns.push({
      psgc: r.psgc,
      name: r.name,
      otherNames: r.other_names.split(";").map((n) => n.trim()).filter(Boolean),
      expectedBarangays: Number(r.expected_barangays),
      expectedPopulation: Number(r.expected_population),
      barangaysInspectedPerWeek: capacity === "" ? null : Number(capacity),
    });
  });
  if (new Set(towns.map((t) => t.psgc)).size !== towns.length) problems.push("a town code appears twice");
  if (towns.length === 0 && problems.length === 0) problems.push("no towns listed");
  if (problems.length > 0) throw new Error(`towns.csv: ${problems.join("; ")}`);
  return towns.sort((a, b) => a.psgc.localeCompare(b.psgc));
}
