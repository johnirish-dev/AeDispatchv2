// The barangay outlines of one town for the cluster map: the town's boundary file in data/, turned into
// metres on one flat local scale (enough across a town), with each barangay's label point (the place its
// bubble is drawn, always inside its outline; see labelPoints.ts) on the same scale.
// x runs east and y south, from the town's north-west corner, so they can be drawn in an SVG as they are.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AppError } from "../errors";
import { Barangay, loadBarangays } from "./barangays";
import { BASEMAP_FILE, BASEMAP_MANIFEST, Basemap, townBasemap } from "./basemap";
import { BARANGAYS_FILE, REGISTRY_DIR, TOWNS_FILE } from "./files";
import { LABEL_POINTS_FILE, LabelPoint, loadLabelPoints } from "./labelPoints";
import { nameKey } from "./names";
import { Town, loadTowns } from "./towns";

export const ATTRIBUTION = "Boundaries: faeldon/philippines-json-maps (MIT), PSGC 3Q 2026.";
const METRES_PER_DEGREE_LAT = 110_574;
const METRES_PER_DEGREE_LON_AT_EQUATOR = 111_320;

type Ring = [number, number][];
interface Feature {
  properties: { adm4_psgc: number | string; adm4_en?: string };
  geometry: { type: "Polygon"; coordinates: Ring[] } | { type: "MultiPolygon"; coordinates: Ring[][] };
}

export interface Outlines {
  attribution: string;
  width: number;
  height: number;
  /** x and y: the barangay's label point, where its bubble is drawn. */
  barangays: { psgc: string; name: string; x: number; y: number; rings: Ring[] }[];
  /** Roads, rivers and the coast under the outlines, or null if their file is missing or wrong. */
  basemap: Basemap | null;
}

/** A point in latitude and longitude on the same scale as the outlines. */
export type Projector = (lat: number, lon: number) => [number, number];

const cache = new Map<string, { stamp: string; outlines: Outlines; project: Projector }>();

/** Whether the point lies inside the rings (even-odd, so holes count as outside). */
export function insideRings(rings: readonly Ring[], x: number, y: number): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** The distance in metres from the point to the nearest outline edge, or 0 if the point is inside. */
export function distanceOutside(rings: readonly Ring[], x: number, y: number): number {
  if (insideRings(rings, x, y)) return 0;
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j];
      const [bx, by] = ring[i];
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
      best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
    }
  }
  return best;
}

/**
 * Turns a town's boundary file (its text) into outlines, with the same checks as the Python side
 * (model/spatial.py): the file matches the SHA-256 in towns.csv, every feature has a registered code
 * that appears once and a name that agrees with the registry, no outline is empty, and every barangay of
 * the town has an outline. Stops, listing every problem, if not.
 */
export function buildOutlines(town: Town, barangays: readonly Barangay[], raw: string, labels: Map<string, LabelPoint> = loadLabelPoints(barangays)): { outlines: Outlines; project: Projector } {
  const problems: string[] = [];
  if (town.boundarySha256 && createHash("sha256").update(raw).digest("hex") !== town.boundarySha256) {
    throw new Error(`${town.boundaryFile} does not match the SHA-256 in towns.csv`);
  }
  const names = new Map(barangays.map((b) => [b.psgc, b.name]));
  const rings = new Map<string, Ring[]>();
  for (const f of (JSON.parse(raw) as { features: (Feature & { properties: { adm4_en?: string } })[] }).features) {
    const code = String(f.properties.adm4_psgc ?? "").trim();
    const psgc = /^\d+$/.test(code) ? code.padStart(10, "0") : code;
    if (!/^\d{10}$/.test(psgc)) problems.push(`a feature with code "${code}" is not a PSGC code`);
    else if (rings.has(psgc)) problems.push(`${psgc} appears twice`);
    else if (!names.has(psgc)) problems.push(`${psgc} is in the boundary file but not in the registry`);
    else {
      if (nameKey(String(f.properties.adm4_en ?? "")) !== nameKey(names.get(psgc)!)) problems.push(`${psgc}: the outline is named "${f.properties.adm4_en}" but the registry says "${names.get(psgc)}"`);
      const parts = f.geometry.type === "Polygon" ? f.geometry.coordinates : f.geometry.coordinates.flat();
      if (parts.length === 0 || parts.some((ring) => ring.length < 4)) problems.push(`${psgc} (${names.get(psgc)}): the outline is empty or has too few points`);
      rings.set(psgc, parts);
    }
  }
  const mine = barangays.filter((b) => b.townPsgc === town.psgc);
  const missing = mine.filter((b) => !rings.has(b.psgc)).map((b) => b.name);
  if (missing.length) problems.push(`no outline for: ${missing.join(", ")}`);
  if (problems.length) throw new Error(`${town.boundaryFile} does not match the registry: ${problems.join("; ")}`);

  const points = mine.flatMap((b) => rings.get(b.psgc)!.flat());
  const lons = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  const west = Math.min(...lons);
  const north = Math.max(...lats);
  const perLon = METRES_PER_DEGREE_LON_AT_EQUATOR * Math.cos((((north + Math.min(...lats)) / 2) * Math.PI) / 180);
  const x = (lon: number) => Math.round((lon - west) * perLon);
  const y = (lat: number) => Math.round((north - lat) * METRES_PER_DEGREE_LAT);
  const outlines: Outlines = {
    attribution: ATTRIBUTION,
    width: x(Math.max(...lons)),
    height: y(Math.min(...lats)),
    barangays: mine.map((b) => ({
      psgc: b.psgc, name: b.name, x: x(labels.get(b.psgc)!.lon), y: y(labels.get(b.psgc)!.lat),
      rings: rings.get(b.psgc)!.map((ring) => ring.map(([lon, lat]): [number, number] => [x(lon), y(lat)])),
    })),
    basemap: null,
  };
  return { outlines, project: (lat, lon) => [x(lon), y(lat)] };
}

/** The files an outline is built from, and when each last changed. */
function files(town: Town): string[] {
  return [path.join(REGISTRY_DIR, "..", path.basename(town.boundaryFile)), BARANGAYS_FILE, LABEL_POINTS_FILE, TOWNS_FILE];
}
const stampOf = (town: Town) => [...files(town), BASEMAP_FILE, BASEMAP_MANIFEST].filter((f) => fs.existsSync(f)).map((f) => `${fs.statSync(f).mtimeMs}:${fs.statSync(f).size}`).join("|");

function build(town: Town): { outlines: Outlines; project: Projector } {
  try {
    const made = buildOutlines(town, loadBarangays(), fs.readFileSync(files(town)[0], "utf8"));
    const { width, height } = made.outlines;
    made.outlines.basemap = townBasemap(made.project, width, height, Math.max(width, height) * 0.2);
    return made;
  } catch (err) {
    // the officer sees what is wrong with the data files, not a bare "something went wrong"
    if (err instanceof AppError) throw err;
    console.error("[map] the outline files could not be used:", (err as Error).message);
    throw new AppError(500, `The map's outline files could not be used. ${(err as Error).message}`);
  }
}

/** Built once per town, and again when one of its files has changed, so replacing a file needs no restart. */
function built(townPsgc: string) {
  const town = loadTowns().find((t) => t.psgc === townPsgc);
  if (!town) throw new AppError(404, "No outlines are stored for this town.");
  const stamp = stampOf(town);
  const have = cache.get(townPsgc);
  if (have && have.stamp === stamp) return have;
  const fresh = { stamp, ...build(town) };
  cache.set(townPsgc, fresh);
  return fresh;
}

export const townOutlines = (townPsgc: string): Outlines => built(townPsgc).outlines;
export const townProjector = (townPsgc: string): Projector => built(townPsgc).project;
