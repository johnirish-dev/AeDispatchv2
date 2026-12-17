// The roads, rivers and coast the cluster map draws under the barangay outlines (data/basemap/basemap.json,
// made from OpenStreetMap by model/build_basemap.py; see data/basemap/manifest.json for where it came from).
// They are only there so the map reads as a place. The file is checked against the SHA-256 in its manifest,
// and a missing or wrong file leaves the map without them rather than stopping it.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const BASEMAP_DIR = path.join(__dirname, "..", "..", "data", "basemap");
export const BASEMAP_FILE = path.join(BASEMAP_DIR, "basemap.json");
export const BASEMAP_MANIFEST = path.join(BASEMAP_DIR, "manifest.json");

export const BASEMAP_KINDS = ["road_major", "road_secondary", "river", "canal", "coast"] as const;
export type BasemapKind = (typeof BASEMAP_KINDS)[number];

/** A line in metres on the town's own scale (see outlines.ts). */
export interface BasemapLine {
  kind: BasemapKind;
  points: [number, number][];
}
export interface Basemap {
  attribution: string;
  lines: BasemapLine[];
}

export interface Stored {
  attribution: string;
  lines: { kind: BasemapKind; points: [number, number][] }[]; // longitude, latitude
}

let cache: { stamp: string; stored: Stored | null } | undefined;

const stampOf = () => [BASEMAP_FILE, BASEMAP_MANIFEST].map((f) => (fs.existsSync(f) ? `${fs.statSync(f).mtimeMs}:${fs.statSync(f).size}` : "none")).join("|");

/** The lines in a basemap folder, or null (with the reason logged) if they are missing or do not match the manifest. */
export function readBasemap(dir: string): Stored | null {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as { attribution: string; output: { sha256: string } };
    const text = fs.readFileSync(path.join(dir, "basemap.json"), "utf8");
    if (createHash("sha256").update(text).digest("hex") !== manifest.output.sha256) throw new Error("basemap.json does not match the SHA-256 in manifest.json");
    const lines = (JSON.parse(text) as { lines: Stored["lines"] }).lines;
    if (!Array.isArray(lines) || lines.some((l) => !BASEMAP_KINDS.includes(l.kind) || !Array.isArray(l.points) || l.points.length < 2)) throw new Error("basemap.json has a line that is not valid");
    return { attribution: manifest.attribution, lines };
  } catch (err) {
    console.error("[map] the roads, rivers and coast are not drawn:", (err as Error).message);
    return null;
  }
}

/** The stored lines, read again when either file changes. */
function stored(): Stored | null {
  const stamp = stampOf();
  if (!cache || cache.stamp !== stamp) cache = { stamp, stored: readBasemap(BASEMAP_DIR) };
  return cache.stored;
}

/**
 * The lines near a town, in metres on its scale. Only the parts within `margin` metres outside the box
 * (0 to width, 0 to height) are kept, each cut where the line leaves it and rejoined where it comes back,
 * with one point beyond the margin so a cut line still reaches the edge.
 */
export function townBasemap(project: (lat: number, lon: number) => [number, number], width: number, height: number, margin: number): Basemap | null {
  const have = stored();
  if (!have) return null;
  const inside = ([x, y]: [number, number]) => x >= -margin && x <= width + margin && y >= -margin && y <= height + margin;
  const lines: BasemapLine[] = [];
  for (const line of have.lines) {
    const points = line.points.map(([lon, lat]) => project(lat, lon));
    let run: [number, number][] = [];
    const flush = () => {
      if (run.length >= 2) lines.push({ kind: line.kind, points: run });
      run = [];
    };
    points.forEach((p, i) => {
      if (inside(p)) {
        if (run.length === 0 && i > 0) run.push(points[i - 1]); // the point just outside, so the line reaches the edge
        run.push(p);
      } else if (run.length > 0) {
        run.push(p);
        flush();
      }
    });
    flush();
  }
  return { attribution: have.attribution, lines };
}
