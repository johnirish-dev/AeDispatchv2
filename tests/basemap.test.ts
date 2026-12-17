import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BASEMAP_DIR, readBasemap, townBasemap } from "../src/registry/basemap";
import { townOutlines, townProjector } from "../src/registry/outlines";

const DARAGA = "0500503000";
const made: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function folder(text: string, sha = createHash("sha256").update(text).digest("hex")): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "basemap-"));
  made.push(dir);
  fs.writeFileSync(path.join(dir, "basemap.json"), text);
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ attribution: "© OpenStreetMap contributors", output: { sha256: sha } }));
  return dir;
}

describe("the roads, rivers and coast", () => {
  it("are read from the stored file and credited to OpenStreetMap", () => {
    const have = readBasemap(BASEMAP_DIR);
    expect(have?.attribution).toBe("© OpenStreetMap contributors");
    expect(new Set(have?.lines.map((l) => l.kind))).toEqual(new Set(["road_major", "road_secondary", "river", "canal", "coast"]));
  });

  it("are left out, with the reason logged, if the file is missing, changed or invalid", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(readBasemap(path.join(os.tmpdir(), "no-such-basemap-folder"))).toBeNull();
    expect(readBasemap(folder('{"lines":[]}', "0".repeat(64)))).toBeNull(); // does not match its manifest
    expect(readBasemap(folder('{"lines":[{"kind":"motorway","points":[[1,2],[3,4]]}]}'))).toBeNull(); // a kind the map does not draw
    expect(readBasemap(folder('{"lines":[{"kind":"river","points":[[1,2]]}]}'))).toBeNull(); // a line of one point
    expect(readBasemap(folder('{"lines":[{"kind":"river","points":[[1,2],[3,4]]}]}'))).not.toBeNull();
    expect(quiet).toHaveBeenCalledTimes(4);
  });

  it("are cut to the town's surroundings, each cut line still reaching past the edge", () => {
    const { width, height } = townOutlines(DARAGA);
    const margin = 500;
    const lines = townBasemap(townProjector(DARAGA), width, height, margin)!.lines;
    expect(lines.length).toBeGreaterThan(20);
    const inside = ([x, y]: [number, number]) => x >= -margin && x <= width + margin && y >= -margin && y <= height + margin;
    for (const line of lines) {
      expect(line.points.length).toBeGreaterThanOrEqual(2);
      expect(line.points.slice(1, -1).every(inside)).toBe(true); // only the two ends may lie beyond the margin
      expect(line.points.some(inside)).toBe(true);
    }
  });

  it("come with the town's outlines, on the same scale", () => {
    const { basemap, width, height } = townOutlines(DARAGA);
    expect(basemap?.attribution).toBe("© OpenStreetMap contributors");
    const xs = basemap!.lines.flatMap((l) => l.points.map((p) => p[0]));
    expect(Math.min(...xs)).toBeLessThan(0.1 * width); // lines reach round the town, not only inside it
    expect(JSON.stringify(basemap).length).toBeLessThan(400_000); // a screen's worth, not the whole province
    expect(height).toBeGreaterThan(0);
  });
});
