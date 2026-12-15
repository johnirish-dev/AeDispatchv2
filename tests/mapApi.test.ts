import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createStaff } from "../src/db/repositories/userRepo";
import { hashPassword } from "../src/db/security";
import { loadNeighbours } from "../src/registry/adjacency";
import { loadBarangays, syncBarangays } from "../src/registry/barangays";
import { townOutlines } from "../src/registry/outlines";
import { installModel } from "../src/services/modelInstall";
import { MIN_SHOWN, RATE_EDGE, MapBarangay, rateBin } from "../src/services/scoring/map";
import { Api, Client, startApi, TEST_PASSWORD } from "./apiHelpers";

// these tests load two towns and draw thousands of permutations
vi.setConfig({ testTimeout: 30_000 });

const DARAGA = "0500503000";
const LEGAZPI = "0500506000";
const barangays = loadBarangays();
const daragaOwn = barangays.filter((b) => b.townPsgc === DARAGA);

describe("the cluster map", () => {
  let api: Api;
  let daraga: Client;
  let legazpi: Client;

  // SYNTHETIC: 12 weeks of zeros, then 4 cases in the first two barangays in the latest week
  const file = (town: string) => {
    const mine = barangays.filter((b) => b.townPsgc === town);
    const weeks = Array.from({ length: 12 }, (_, i) => `2026-W${String(i + 9).padStart(2, "0")}`);
    return "week,barangay,cases\n" + weeks.flatMap((w) => mine.map((b, i) => `${w},"${b.name}",${w === "2026-W20" && i < 2 ? 4 : 0}`)).join("\n") + "\n";
  };
  const load = (client: Client, town: string) =>
    client.request("POST", "/api/officer/cases/import?label=SYNTHETIC&name=a.csv", file(town), { "content-type": "text/csv" });

  beforeAll(async () => {
    api = await startApi();
    syncBarangays(api.db, barangays);
    createStaff(api.db, { username: "ana", displayName: "Ana (test)", passwordHash: hashPassword(TEST_PASSWORD), townPsgc: LEGAZPI });
    installModel(api.db, fs.readFileSync(path.join(__dirname, "..", "data", "models", "SYNTHETIC_model.json"), "utf8"));
    daraga = await api.officer();
    legazpi = api.client();
    await legazpi.post("/api/auth/login", { username: "ana", password: TEST_PASSWORD });
  });
  afterAll(() => api.close());

  it("is for signed-in officers only", async () => {
    for (const url of ["/api/officer/map", "/api/officer/map/outlines"]) expect((await api.client().get(url)).status).toBe(401);
  });

  it("says so when nothing has been scored", async () => {
    expect((await daraga.get("/api/officer/map")).body).toMatchObject({ problem: "no_scores", weeks: [], barangays: [] });
  });

  it("shows the officer's own town from the stored score, and no case counts", async () => {
    await load(daraga, DARAGA);
    await load(legazpi, LEGAZPI);
    const { body } = await daraga.get(`/api/officer/map?town=${LEGAZPI}`);
    expect(body).toMatchObject({ problem: null, dataLabel: "SYNTHETIC", town: { psgc: DARAGA }, rateBins: { minShown: MIN_SHOWN, edge: RATE_EDGE } });
    expect(body.weeks).toContain(body.week.label);
    expect(body.barangays.map((b: MapBarangay) => b.psgc).sort()).toEqual(daragaOwn.map((b) => b.psgc).sort());
    // the two with 4 cases are confirmed clusters and leave the "fewer than 3" bin
    const clusters = body.barangays.filter((b: MapBarangay) => b.cluster === "confirmed");
    expect(clusters.map((b: MapBarangay) => b.psgc).sort()).toEqual(daragaOwn.slice(0, 2).map((b) => b.psgc).sort());
    expect(body.barangays.filter((b: MapBarangay) => b.bin !== "few")).toHaveLength(2);
    expect(body.pattern.testable).toBe(true);
    // only these fields: no total, rate or local value from which a count could be worked out
    for (const b of body.barangays) {
      expect(Object.keys(b).sort()).toEqual(["bin", "cluster", "clusterByCount", "clusterByTotal", "level", "name", "psgc", "reason", "standsOut"]);
    }
    expect(Object.keys(body).sort()).toEqual(["barangays", "casesTo", "dataLabel", "pattern", "problem", "rateBins", "town", "week", "weeks"]);
    expect((await daraga.get("/api/officer/map?week=2020-W01")).status).toBe(404);
  });

  it("tests no pattern, and calls no count few, where a count is not known", async () => {
    // Legazpi's map has not been asked for yet: a stored run's pattern is worked out once
    const run = (api.db.prepare("SELECT MAX(id) AS id FROM score_run WHERE town_psgc = ?").get(LEGAZPI) as { id: number }).id;
    const { psgc } = api.db.prepare("SELECT psgc FROM score WHERE run_id = ? AND cluster = 0 LIMIT 1").get(run) as { psgc: string };
    api.db.prepare("UPDATE score SET window_total = NULL WHERE run_id = ? AND psgc = ?").run(run, psgc);
    const { body } = await legazpi.get("/api/officer/map");
    expect(body.pattern).toEqual({ testable: false, reason: "counts_incomplete" });
    expect(body.barangays.find((b: MapBarangay) => b.psgc === psgc).bin).toBeNull();
    expect(body.barangays.filter((b: MapBarangay) => b.standsOut)).toEqual([]);
  });

  it("bins rates per 1,000, with every count below the minimum in one bin", () => {
    expect([0, 1, 2].map((n) => rateBin(n, 100))).toEqual(["few", "few", "few"]);
    expect(rateBin(3, 4000)).toBe("low");
    expect(rateBin(19, 4000)).toBe("low");
    expect(rateBin(20, 4000)).toBe("high"); // 5 per 1,000
  });

  it("never lets a bin hold one exact count: the smallest barangays are not split", () => {
    expect(rateBin(3, 794)).toBe("some"); // "low" would be exactly 3 (3.8 per 1,000; 4 is 5.0)
    expect(rateBin(40, 794)).toBe("some");
    expect(rateBin(3, 500)).toBe("high"); // no count of 3 or more is "low", so "high" says nothing more than 3 or more
    for (const b of barangays) {
      const counts = Array.from({ length: 200 }, (_, i) => i + MIN_SHOWN);
      for (const bin of ["low", "high"] as const) {
        const inBin = counts.filter((n) => rateBin(n, b.population) === bin);
        // "high" is open ended; "low" never holds exactly one number
        if (bin === "low") expect(inBin.length).not.toBe(1);
      }
    }
  });

  it("marks a patch of high neighbours as a hot spot, and never marks low ones", async () => {
    // SYNTHETIC: the best-connected barangay and its neighbours all have 40 cases in the latest week
    const neighbours = loadNeighbours();
    const own = new Set(daragaOwn.map((b) => b.psgc));
    const centre = [...own].sort((a, b) => neighbours.get(b)!.length - neighbours.get(a)!.length)[0];
    const hot = new Set([centre, ...neighbours.get(centre)!.filter((n) => own.has(n))]);
    const weeks = Array.from({ length: 12 }, (_, i) => `2026-W${String(i + 9).padStart(2, "0")}`);
    const text = "week,barangay,cases\n" + weeks.flatMap((w) => daragaOwn.map((b) => `${w},"${b.name}",${w === "2026-W20" && hot.has(b.psgc) ? 40 : 0}`)).join("\n") + "\n";
    const done = await daraga.request("POST", "/api/officer/cases/import?label=SYNTHETIC&name=b.csv", text, { "content-type": "text/csv" });
    expect(done.status).toBe(200);
    const { body } = await daraga.get("/api/officer/map");
    const marked = body.barangays.filter((b: MapBarangay) => b.standsOut);
    expect(marked.length).toBeGreaterThan(0);
    for (const b of marked) {
      expect(["hot_spot", "higher_than_neighbours"]).toContain(b.standsOut);
      expect(hot.has(b.psgc)).toBe(true); // nothing outside the patch, in particular no low barangay
    }
    expect(marked.some((b: MapBarangay) => b.standsOut === "hot_spot")).toBe(true);
  });

  it("gives each town its own outlines, on one scale with its centroids", async () => {
    const { body } = await daraga.get("/api/officer/map/outlines");
    expect(body.attribution).toContain("faeldon/philippines-json-maps (MIT)");
    expect(body.barangays.map((b: { psgc: string }) => b.psgc).sort()).toEqual(daragaOwn.map((b) => b.psgc).sort());
    for (const b of townOutlines(LEGAZPI).barangays) {
      const xs = b.rings.flat().map((p) => p[0]);
      const ys = b.rings.flat().map((p) => p[1]);
      expect(b.x >= Math.min(...xs) && b.x <= Math.max(...xs) && b.y >= Math.min(...ys) && b.y <= Math.max(...ys)).toBe(true);
    }
    expect(townOutlines(LEGAZPI).barangays).toHaveLength(70);
  });
});
