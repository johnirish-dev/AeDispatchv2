// The towns (cities and municipalities) the project knows: data/registry/towns.csv.
// Nothing may assume a particular town. A barangay's town follows from its PSGC code:
// the first seven digits, then "000".

import { TOWNS_FILE, readTable } from "./files";

export const TOWN_COLUMNS = [
  "psgc", "name", "other_names", "expected_barangays", "expected_population", "expected_source",
  "boundary_file", "boundary_sha256", "team_visits_per_week_max",
  "team_visits_status", "neighbour_tolerance_m",
] as const;

export interface Town {
  psgc: string;
  name: string;
  otherNames: string[];
  expectedBarangays: number;
  expectedPopulation: number;
  /** The town's barangay outlines, a file in data/. */
  boundaryFile: string;
  /** SHA-256 of that file, as recorded in towns.csv; empty where none is recorded. */
  boundarySha256: string;
  /** How far apart two outlines may be and still count as neighbours (metres), worked out from the outlines; null where not yet worked out. */
  neighbourToleranceM: number | null;
  /** For the replay evaluation only (model/replay.py); the app assigns and caps no team visits. */
  teamVisitsPerWeekMax: number | null;
  /** How far that ceiling can be trusted; empty only where there is none. */
  teamVisitsStatus: string;
}

export const townOf = (barangayPsgc: string) => `${barangayPsgc.slice(0, 7)}000`;

export function loadTowns(file: string = TOWNS_FILE): Town[] {
  const problems: string[] = [];
  const towns: Town[] = [];
  readTable(file, TOWN_COLUMNS).forEach((r, i) => {
    const line = i + 2;
    if (!/^\d{7}000$/.test(r.psgc)) return void problems.push(`line ${line}: "${r.psgc}" is not a 10-digit town PSGC code`);
    if (!/^\d+$/.test(r.expected_barangays) || !/^\d+$/.test(r.expected_population)) return void problems.push(`line ${line}: expected counts must be whole numbers`);
    const ceiling = r.team_visits_per_week_max.trim();
    const status = r.team_visits_status.trim();
    if (ceiling !== "" && !/^[1-9]\d*$/.test(ceiling)) return void problems.push(`line ${line}: team_visits_per_week_max must be empty or a positive whole number`);
    if ((ceiling === "") !== (status === "")) return void problems.push(`line ${line}: team_visits_status says how far the ceiling can be trusted, so give both or neither`);
    towns.push({
      psgc: r.psgc,
      name: r.name,
      otherNames: r.other_names.split(";").map((n) => n.trim()).filter(Boolean),
      expectedBarangays: Number(r.expected_barangays),
      expectedPopulation: Number(r.expected_population),
      boundaryFile: r.boundary_file,
      boundarySha256: r.boundary_sha256.trim().toLowerCase(),
      neighbourToleranceM: r.neighbour_tolerance_m.trim() === "" || !Number.isFinite(Number(r.neighbour_tolerance_m)) ? null : Number(r.neighbour_tolerance_m),
      teamVisitsPerWeekMax: ceiling === "" ? null : Number(ceiling),
      teamVisitsStatus: status,
    });
  });
  if (new Set(towns.map((t) => t.psgc)).size !== towns.length) problems.push("a town code appears twice");
  if (towns.length === 0 && problems.length === 0) problems.push("no towns listed");
  if (problems.length > 0) throw new Error(`towns.csv: ${problems.join("; ")}`);
  return towns.sort((a, b) => a.psgc.localeCompare(b.psgc));
}
