// Approximate purok locations for the cluster map: data/registry/purok_locations.csv, optional and kept
// by hand. One point per purok, each with its source (for example OpenStreetMap, whose data is ODbL and
// must be credited, or the BHWs). The file is empty until the health office or a source provides points.
//
// Privacy: a point is where a purok roughly is, never a household. It is shown only to the officer, as a
// marker labelled "approximate purok location", never as a boundary. So a latitude or longitude may have
// at most 4 decimals (about 11 m).
//
// The outlines are simplified and approximate, so a point just outside its barangay's outline is accepted
// when it is within the town's neighbour tolerance (towns.csv); farther out, the file is refused, and the
// message says how far outside the point is.

import path from "node:path";
import { Barangay } from "./barangays";
import { REGISTRY_DIR, readTable } from "./files";
import { distanceOutside, townOutlines, townProjector } from "./outlines";
import { purokKey } from "./puroks";
import { loadTowns } from "./towns";

export const PUROK_LOCATIONS_FILE = path.join(REGISTRY_DIR, "purok_locations.csv");
export const PUROK_LOCATION_COLUMNS = ["psgc", "purok", "lat", "lon", "source"] as const;

// the same rule as a purok name in a case file (src/services/ingestion/caseFile.ts)
const MAX_PUROK = 40;
export const MAX_DECIMALS = 4;
const decimals = (text: string) => (text.trim().split(".")[1] ?? "").length;
const PUROK_CHARACTERS = /^[\p{L}\p{M}\p{N} .,'’()/#&–-]*$/u;

export interface PurokLocation {
  name: string;
  lat: number;
  lon: number;
  source: string;
  /** Metres outside the (simplified) outline, for a point accepted only because of the tolerance; 0 if inside. */
  outsideM: number;
}

/** psgc -> purokKey -> the point. Stops, listing every problem, if the file is wrong. */
export function loadPurokLocations(barangays: readonly Barangay[], file: string = PUROK_LOCATIONS_FILE): Map<string, Map<string, PurokLocation>> {
  const known = new Map(barangays.map((b) => [b.psgc, b]));
  const tolerance = new Map(loadTowns().map((t) => [t.psgc, t.neighbourToleranceM ?? 0]));
  const out = new Map<string, Map<string, PurokLocation>>();
  // each town's outlines and projector once per file, not once per row
  const towns = new Map<string, { shapes: Map<string, ReturnType<typeof townOutlines>["barangays"][number]>; project: ReturnType<typeof townProjector> }>();
  const townOf = (psgc: string) => towns.get(psgc) ?? towns.set(psgc, { shapes: new Map(townOutlines(psgc).barangays.map((b) => [b.psgc, b])), project: townProjector(psgc) }).get(psgc)!;
  const problems: string[] = [];
  readTable(file, PUROK_LOCATION_COLUMNS).forEach((r, i) => {
    const where = `line ${i + 2}`;
    const barangay = known.get(r.psgc);
    const name = r.purok.trim().replace(/\s+/g, " ");
    const lat = Number(r.lat);
    const lon = Number(r.lon);
    const source = r.source.trim();
    if (!barangay) return void problems.push(`${where}: "${r.psgc}" is not a registered barangay`);
    if (name === "") return void problems.push(`${where}: the purok name is empty`);
    if ([...name].length > MAX_PUROK || !PUROK_CHARACTERS.test(name)) return void problems.push(`${where}: "${name}" is not a valid purok name (at most ${MAX_PUROK} characters; letters, numbers, spaces and . , ' - ( ) / # & only)`);
    if (source === "") return void problems.push(`${where}: a location needs its source`);
    if (r.lat.trim() === "" || r.lon.trim() === "" || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return void problems.push(`${where}: the latitude and longitude must be numbers (latitude first, then longitude)`);
    if (decimals(r.lat) > MAX_DECIMALS || decimals(r.lon) > MAX_DECIMALS) return void problems.push(`${where}: ${barangay.name}, ${name}: use at most ${MAX_DECIMALS} decimals (about 11 m); a point is a purok's rough centre, never a household`);
    const byKey = out.get(r.psgc) ?? out.set(r.psgc, new Map()).get(r.psgc)!;
    if (byKey.has(purokKey(name))) return void problems.push(`${where}: ${barangay.name}, ${name} appears twice`);
    const { shapes, project } = townOf(barangay.townPsgc);
    const shape = shapes.get(r.psgc);
    const [x, y] = project(lat, lon);
    if (!shape) return void problems.push(`${where}: ${barangay.name} has no outline`);
    const outsideM = Math.round(distanceOutside(shape.rings, x, y));
    const limit = Math.round(tolerance.get(barangay.townPsgc) ?? 0);
    if (outsideM > limit) return void problems.push(`${where}: ${barangay.name}, ${name} is ${outsideM} m outside the barangay's outline (the outlines are simplified, so up to ${limit} m is accepted); check the point and the barangay`);
    byKey.set(purokKey(name), { name, lat, lon, source, outsideM });
  });
  if (problems.length) throw new Error(`${problems.length} problem(s) in ${path.basename(file)}: ${problems.join("; ")}`);
  return out;
}
