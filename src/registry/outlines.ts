// The barangay outlines of one town for the cluster map: the town's boundary file in data/, turned into
// metres on one flat local scale (enough across a town), with the registry's centroids on the same scale.
// x runs east and y south, from the town's north-west corner, so they can be drawn in an SVG as they are.

import fs from "node:fs";
import path from "node:path";
import { AppError } from "../errors";
import { Barangay, loadBarangays } from "./barangays";
import { REGISTRY_DIR } from "./files";
import { loadTowns } from "./towns";

export const ATTRIBUTION = "Boundaries: faeldon/philippines-json-maps (MIT), PSGC 3Q 2026.";
const METRES_PER_DEGREE_LAT = 110_574;
const METRES_PER_DEGREE_LON_AT_EQUATOR = 111_320;

type Ring = [number, number][];
interface Feature {
  properties: { adm4_psgc: number | string };
  geometry: { type: "Polygon"; coordinates: Ring[] } | { type: "MultiPolygon"; coordinates: Ring[][] };
}

export interface Outlines {
  attribution: string;
  width: number;
  height: number;
  barangays: { psgc: string; name: string; x: number; y: number; rings: Ring[] }[];
}

const cache = new Map<string, Outlines>();

function build(townPsgc: string, barangays: readonly Barangay[]): Outlines {
  const town = loadTowns().find((t) => t.psgc === townPsgc);
  if (!town) throw new AppError(404, "No outlines are stored for this town.");
  const file = path.join(REGISTRY_DIR, "..", path.basename(town.boundaryFile));
  const features = (JSON.parse(fs.readFileSync(file, "utf8")) as { features: Feature[] }).features;
  const rings = new Map(features.map((f) => [
    String(f.properties.adm4_psgc).padStart(10, "0"),
    f.geometry.type === "Polygon" ? f.geometry.coordinates : f.geometry.coordinates.flat(),
  ]));
  const mine = barangays.filter((b) => b.townPsgc === townPsgc);
  const missing = mine.filter((b) => !rings.has(b.psgc)).map((b) => b.name);
  if (missing.length) throw new Error(`${town.boundaryFile} has no outline for: ${missing.join(", ")}`);

  const points = mine.flatMap((b) => rings.get(b.psgc)!.flat());
  const lons = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  const west = Math.min(...lons);
  const north = Math.max(...lats);
  const perLon = METRES_PER_DEGREE_LON_AT_EQUATOR * Math.cos((((north + Math.min(...lats)) / 2) * Math.PI) / 180);
  const x = (lon: number) => Math.round((lon - west) * perLon);
  const y = (lat: number) => Math.round((north - lat) * METRES_PER_DEGREE_LAT);
  return {
    attribution: ATTRIBUTION,
    width: x(Math.max(...lons)),
    height: y(Math.min(...lats)),
    barangays: mine.map((b) => ({
      psgc: b.psgc, name: b.name, x: x(b.lon), y: y(b.lat),
      rings: rings.get(b.psgc)!.map((ring) => ring.map(([lon, lat]): [number, number] => [x(lon), y(lat)])),
    })),
  };
}

/** Read once per town: the files do not change while the app runs. */
export function townOutlines(townPsgc: string): Outlines {
  return cache.get(townPsgc) ?? cache.set(townPsgc, build(townPsgc, loadBarangays())).get(townPsgc)!;
}
