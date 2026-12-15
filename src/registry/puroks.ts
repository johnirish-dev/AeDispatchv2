// How many puroks each barangay has: data/registry/barangay_puroks.csv, kept by hand, as in
// model/puroks.py. A count is optional and is filled only with its source. It lets the cluster
// rule confirm a cluster by counting; a barangay without one is left as it was.

import path from "node:path";
import { REGISTRY_DIR, readTable } from "./files";

export const PUROK_COUNTS_FILE = path.join(REGISTRY_DIR, "barangay_puroks.csv");

/** The name a purok is grouped by: letter case and extra spaces do not count. No other variant is guessed. */
export const purokKey = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * For warnings only, never for grouping: names that differ only by a leading "Purok", "Prk", "Pur", "P"
 * or "No.", punctuation, spacing or leading zeros give the same text here ("Purok 1", "P-01", "1").
 */
export function purokLookalikeKey(name: string): string {
  const words = purokKey(name.replace(/[.#_-]/g, " "));
  const bare = words.replace(/^(?:(?:purok|prk|pur|p|number|no)(?=\s|\d|$)\s*)+/, "").replace(/\s+/g, "").replace(/^0+(?=\d)/, "");
  return bare || words;
}

/** PSGC -> number of puroks, for the barangays where it is filled. */
export function loadPurokCounts(file: string = PUROK_COUNTS_FILE): Map<string, number> {
  const out = new Map<string, number>();
  const seen = new Set<string>();
  const problems: string[] = [];
  readTable(file, ["psgc", "name", "purok_count", "source"]).forEach((r, i) => {
    const line = i + 2;
    const count = r.purok_count.trim();
    const source = r.source.trim();
    if (!/^\d{10}$/.test(r.psgc)) problems.push(`line ${line}: "${r.psgc}" is not a 10-digit PSGC code`);
    else if (seen.has(r.psgc)) problems.push(`line ${line}: ${r.psgc} appears twice`);
    else if (count !== "" && !/^[1-9]\d*$/.test(count)) problems.push(`line ${line}: purok_count must be empty or a positive whole number`);
    else if ((count === "") !== (source === "")) problems.push(`line ${line}: a purok count needs its source, so give both or neither`);
    else if (count !== "") out.set(r.psgc, Number(count));
    seen.add(r.psgc);
  });
  if (problems.length) throw new Error(`${problems.length} problem(s) in ${path.basename(file)}: ${problems.join("; ")}`);
  return out;
}
