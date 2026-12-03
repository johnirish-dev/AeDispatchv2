// Reads the registry's CSV files (data/registry/) into header-keyed rows. The files are
// written by `python -m model.build_registry`; the alias table is kept by hand.

import fs from "node:fs";
import path from "node:path";
import { parseDelimited } from "../services/ingestion/csv";

export const REGISTRY_DIR = path.join(__dirname, "..", "..", "data", "registry");
export const TOWNS_FILE = path.join(REGISTRY_DIR, "towns.csv");
export const BARANGAYS_FILE = path.join(REGISTRY_DIR, "barangays.csv");
export const ALIASES_FILE = path.join(REGISTRY_DIR, "barangay_aliases.csv");
export const WEEK_CALENDAR_FILE = path.join(REGISTRY_DIR, "week_calendar.csv");

/** The rows of a CSV file as { column: text }. Fails if the header is not exactly `columns`. */
export function readTable(file: string, columns: readonly string[]): Record<string, string>[] {
  const records = parseDelimited(fs.readFileSync(file, "utf8"), ",").filter((r) => !(r.length === 1 && r[0] === ""));
  const [header, ...rows] = records;
  if (!header || header.join(",") !== columns.join(",")) {
    throw new Error(`${path.basename(file)}: expected the columns ${columns.join(",")}, found ${header?.join(",") ?? "nothing"}`);
  }
  return rows.map((cells, i) => {
    if (cells.length !== columns.length) throw new Error(`${path.basename(file)} line ${i + 2}: expected ${columns.length} cells, found ${cells.length}`);
    return Object.fromEntries(columns.map((c, j) => [c, cells[j]]));
  });
}
