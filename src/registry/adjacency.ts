// Which barangays border each other: data/registry/barangay_adjacency.csv (built by model/build_adjacency.py).

import path from "node:path";
import { REGISTRY_DIR, readTable } from "./files";

export const ADJACENCY_FILE = path.join(REGISTRY_DIR, "barangay_adjacency.csv");

export function loadNeighbours(file: string = ADJACENCY_FILE): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const r of readTable(file, ["psgc_a", "psgc_b", "gap_m", "shared_edge_m", "kind", "basis"])) {
    for (const [a, b] of [[r.psgc_a, r.psgc_b], [r.psgc_b, r.psgc_a]]) out.set(a, (out.get(a) ?? new Set()).add(b));
  }
  return new Map([...out].map(([code, set]) => [code, [...set].sort()]));
}
