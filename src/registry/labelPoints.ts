// Label points: one point inside every barangay's outline, where the cluster map draws its bubble and
// name. data/registry/barangay_label_points.csv is built by `python -m model.build_label_points` (shapely's
// representative_point, which always lies inside the shape) and records its source. The registry centroid
// can lie outside a curved or L-shaped barangay, so it is not used for this; it stays the centroid for
// everything else.

import path from "node:path";
import { Barangay } from "./barangays";
import { REGISTRY_DIR, readTable } from "./files";

export const LABEL_POINTS_FILE = path.join(REGISTRY_DIR, "barangay_label_points.csv");
export const LABEL_POINT_COLUMNS = ["psgc", "name", "lat", "lon", "source"] as const;

export interface LabelPoint {
  lat: number;
  lon: number;
  source: string;
}

/** psgc -> its label point. Stops, listing every problem, unless every registered barangay has exactly one. */
export function loadLabelPoints(barangays: readonly Barangay[], file: string = LABEL_POINTS_FILE): Map<string, LabelPoint> {
  const known = new Map(barangays.map((b) => [b.psgc, b]));
  const out = new Map<string, LabelPoint>();
  const problems: string[] = [];
  readTable(file, LABEL_POINT_COLUMNS).forEach((r, i) => {
    const where = `line ${i + 2}`;
    const lat = Number(r.lat);
    const lon = Number(r.lon);
    if (!known.has(r.psgc)) return void problems.push(`${where}: "${r.psgc}" is not a registered barangay`);
    if (out.has(r.psgc)) return void problems.push(`${where}: ${r.psgc} appears twice`);
    if (r.lat.trim() === "" || r.lon.trim() === "" || !Number.isFinite(lat) || !Number.isFinite(lon)) return void problems.push(`${where}: ${known.get(r.psgc)!.name}: the latitude and longitude must be numbers`);
    if (r.source.trim() === "") return void problems.push(`${where}: ${known.get(r.psgc)!.name}: the source is empty`);
    out.set(r.psgc, { lat, lon, source: r.source.trim() });
  });
  const missing = barangays.filter((b) => !out.has(b.psgc)).map((b) => b.name);
  if (missing.length) problems.push(`no label point for: ${missing.join(", ")}`);
  if (problems.length) throw new Error(`${path.basename(file)}: ${problems.join("; ")}`);
  return out;
}
