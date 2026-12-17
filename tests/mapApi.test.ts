import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createStaff } from "../src/db/repositories/userRepo";
import { hashPassword } from "../src/db/security";
import { loadNeighbours } from "../src/registry/adjacency";
import { loadBarangays, syncBarangays } from "../src/registry/barangays";
import { buildOutlines, distanceOutside, insideRings, townOutlines, townProjector } from "../src/registry/outlines";
import { loadLabelPoints } from "../src/registry/labelPoints";
import { loadTowns } from "../src/registry/towns";
import { loadPurokLocations } from "../src/registry/purokLocations";
import { installModel } from "../src/services/modelInstall";
import { MIN_SHOWN, RATE_EDGE, MapBarangay, minShownFrom, purokPanel, rateBin } from "../src/services/scoring/map";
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
    // the file has no purok, so the two with 4 cases are only possible clusters (never confirmed on the total); they leave the "fewer than 3" bin
    expect(body.barangays.filter((b: MapBarangay) => b.cluster === "confirmed")).toEqual([]);
    const clusters = body.barangays.filter((b: MapBarangay) => b.cluster === "possible");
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

  describe("the purok panel and approximate purok locations", () => {
    const centre = daragaOwn[0];
    const week = (n: number) => `2026-W${String(n).padStart(2, "0")}`;
    const purokFile = () => {
      const rows = Array.from({ length: 12 }, (_, i) => week(i + 9)).flatMap((w) =>
        daragaOwn.flatMap((b) => {
          if (b.psgc !== centre.psgc || (w !== week(19) && w !== week(20))) return [`${w},"${b.name}",,0`];
          return w === week(19) ? [`${w},"${b.name}",purok 1,1`] : [`${w},"${b.name}",Purok 1,4`, `${w},"${b.name}",Purok 2,1`];
        }));
      return "week,barangay,purok,cases\n" + rows.join("\n") + "\n";
    };
    const tmp = path.join(os.tmpdir(), `purok_locations_${process.pid}.csv`);
    afterAll(() => fs.rmSync(tmp, { force: true }));

    it("shows exact purok counts and the stored status, for the officer's own town only", async () => {
      const done = await daraga.request("POST", "/api/officer/cases/import?label=SYNTHETIC&name=c.csv", purokFile(), { "content-type": "text/csv" });
      expect(done.status).toBe(200);
      const res = await daraga.get(`/api/officer/map/barangays/${centre.psgc}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ psgc: centre.psgc, name: centre.name, cluster: "confirmed", total: 6, unrecorded: 0 });
      expect(res.body.window.map((w: { label: string }) => w.label)).toEqual([week(19), week(20)]);
      expect(res.body.puroks).toMatchObject([{ name: "purok 1", cases: 5, cluster: true, location: null }, { name: "Purok 2", cases: 1, cluster: false, location: null }]);
      // the map itself carries none of this
      expect(JSON.stringify((await daraga.get("/api/officer/map")).body)).not.toMatch(/puroks|unrecorded|"total"/);
      const theirs = barangays.find((b) => b.townPsgc === LEGAZPI)!.psgc;
      expect((await daraga.get(`/api/officer/map/barangays/${theirs}`)).status).toBe(404);
      expect((await daraga.get(`/api/officer/map/barangays/${centre.psgc}?week=2020-W01`)).status).toBe(404);
      expect((await api.client().get(`/api/officer/map/barangays/${centre.psgc}`)).status).toBe(401);
    });

    it("counts cases that name no purok apart from the puroks", async () => {
      const text = purokFile().replace(`${week(20)},"${centre.name}",Purok 2,1`, `${week(20)},"${centre.name}",,1`);
      // a week with both a total and purok rows is refused, so the unrecorded case goes in another week of the window
      const split = text.replace(`${week(20)},"${centre.name}",,1`, "").replace(`${week(19)},"${centre.name}",purok 1,1`, `${week(19)},"${centre.name}",,1`);
      const done = await daraga.request("POST", "/api/officer/cases/import?label=SYNTHETIC&name=d.csv", split, { "content-type": "text/csv" });
      expect(done.status).toBe(200);
      expect((await daraga.get(`/api/officer/map/barangays/${centre.psgc}`)).body).toMatchObject({ total: 5, unrecorded: 1, puroks: [{ name: "Purok 1", cases: 4 }] });
    });

    /** "lat,lon" of a point inside the first barangay's outline, found on a grid around its centroid. */
    const insidePoint = () => {
      const shape = townOutlines(DARAGA).barangays.find((b) => b.psgc === centre.psgc)!;
      for (let i = 0; i < 2000; i++) {
        const lat = Number((centre.lat + ((i % 50) - 25) * 0.0002).toFixed(4));
        const lon = Number((centre.lon + (Math.floor(i / 50) - 20) * 0.0002).toFixed(4));
        const [x, y] = townProjector(DARAGA)(lat, lon);
        if (insideRings(shape.rings, x, y)) return `${lat},${lon}`;
      }
      throw new Error("no point found inside the outline");
    };
    const write = (lines: string[]) => fs.writeFileSync(tmp, ["psgc,purok,lat,lon,source", ...lines].join("\n") + "\n");

    it("takes approximate locations only from a valid file, and draws none from the empty one", () => {
      expect(loadPurokLocations(barangays).size).toBe(0);
      const other = townOutlines(DARAGA).barangays.find((b) => b.psgc !== centre.psgc)!;
      const good = insidePoint();
      write([`${centre.psgc},Purok 1,${good},test file`]);
      expect(loadPurokLocations(barangays, tmp).get(centre.psgc)!.get("purok 1")).toMatchObject({ name: "Purok 1", source: "test file" });
      const bad = (line: string, message: RegExp) => {
        write([line]);
        expect(() => loadPurokLocations(barangays, tmp)).toThrow(message);
      };
      bad(`${centre.psgc},Purok 1,${good},`, /needs its source/);
      bad(`${centre.psgc},Purok 1,north,east,x`, /must be numbers/);
      bad(`0000000000,Purok 1,${good},x`, /not a registered barangay/);
      bad(`${other.psgc},Purok 1,${good},x`, /m outside the barangay's outline/);
      bad(`${centre.psgc},Purok 1,13.068321,123.69940,x`, /at most 4 decimals/);
      bad(`${centre.psgc},"<b>Purok</b>",${good},x`, /not a valid purok name/);
      write([`${centre.psgc},Purok 1,${good},a`, `${centre.psgc},purok  1,${good},b`]);
      expect(() => loadPurokLocations(barangays, tmp)).toThrow(/appears twice/);
    });

    it("still shows the counts when the file of locations is faulty, and says no markers are shown", () => {
      write([`${centre.psgc},Purok 1,north,east,x`]);
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const panel = purokPanel(api.db, DARAGA, centre.psgc, "", tmp);
        expect(panel.notes).toContainEqual({ kind: "locations_file" });
        expect(panel.puroks.every((p) => p.location === null)).toBe(true);
        expect(panel.total).not.toBeNull();
      } finally {
        quiet.mockRestore();
      }
    });

    it("sends a location to the panel, with its source, and lists a purok that has a location but no cases", () => {
      write([`${centre.psgc},Purok 9,${insidePoint()},the BHWs`]);
      const panel = purokPanel(api.db, DARAGA, centre.psgc, "", tmp);
      expect(panel.puroks.find((p) => p.name === "Purok 9")).toMatchObject({ cases: 0, cluster: false, location: { source: "the BHWs" } });
      expect(panel.puroks.filter((p) => p.location)).toHaveLength(1);
    });

    it("warns when a location name differs from a case-file purok only by spelling, and does not match them", () => {
      write([`${centre.psgc},Purok 01,${insidePoint()},test file`]);
      const panel = purokPanel(api.db, DARAGA, centre.psgc, "", tmp);
      expect(panel.notes).toContainEqual({ kind: "lookalike", purok: "Purok 01", caseName: expect.stringMatching(/^purok 1$/i) });
      expect(panel.puroks.find((q) => q.name === "Purok 01")).toMatchObject({ cases: 0 });
    });
  });

  describe("points near the edge of a simplified outline", () => {
    const tolerance = loadTowns().find((t) => t.psgc === DARAGA)!.neighbourToleranceM!;
    const tmp2 = path.join(os.tmpdir(), `purok_edge_${process.pid}.csv`);
    afterAll(() => fs.rmSync(tmp2, { force: true }));
    const shape = townOutlines(DARAGA).barangays[0];
    const project = townProjector(DARAGA);
    const home = barangays.find((b) => b.psgc === shape.psgc)!;
    /** "lat,lon" (4 decimals) whose distance outside the first outline is between `from` and `to` metres. */
    const outsideBy = (from: number, to: number) => {
      for (let i = 0; i < 160_000; i++) {
        const lat = Number((home.lat + (Math.floor(i / 400) - 200) * 0.0001).toFixed(4));
        const lon = Number((home.lon + ((i % 400) - 200) * 0.0001).toFixed(4));
        const [x, y] = project(lat, lon);
        const d = distanceOutside(shape.rings, x, y);
        if (d >= from && d <= to) return { at: `${lat},${lon}`, d };
      }
      throw new Error("no such point found");
    };
    const write2 = (line: string) => fs.writeFileSync(tmp2, `psgc,purok,lat,lon,source\n${line}\n`);

    it("accepts a point just outside, within the town's tolerance, and says so in the panel", () => {
      const { at, d } = outsideBy(20, tolerance - 20);
      write2(`${shape.psgc},Purok 1,${at},test file`);
      const found = loadPurokLocations(barangays, tmp2).get(shape.psgc)!.get("purok 1")!;
      expect(found.outsideM).toBe(Math.round(d));
      expect(purokPanel(api.db, DARAGA, shape.psgc, "", tmp2).notes).toEqual([{ kind: "near_edge", purok: "Purok 1", metres: Math.round(d) }]);
    });

    it("refuses a point beyond the tolerance, and says how far outside it is", () => {
      const { at, d } = outsideBy(tolerance + 60, tolerance + 400);
      write2(`${shape.psgc},Purok 1,${at},test file`);
      expect(() => loadPurokLocations(barangays, tmp2)).toThrow(new RegExp(`${Math.round(d)} m outside the barangay's outline.*up to ${Math.round(tolerance)} m is accepted`));
    });
  });

  it("checks the boundary file against the registry as the Python side does", () => {
    const town = loadTowns().find((t) => t.psgc === DARAGA)!;
    const raw = fs.readFileSync(path.join(__dirname, "..", "data", town.boundaryFile), "utf8");
    const open = { ...town, boundarySha256: "" };
    expect(() => buildOutlines(town, barangays, raw)).not.toThrow();
    expect(() => buildOutlines({ ...town, boundarySha256: "0".repeat(64) }, barangays, raw)).toThrow(/SHA-256/);
    const json = JSON.parse(raw) as { features: { properties: Record<string, unknown>; geometry: { coordinates: unknown } }[] };
    const broken = (edit: (f: typeof json.features) => void) => {
      const copy = JSON.parse(raw) as typeof json;
      edit(copy.features);
      return JSON.stringify(copy);
    };
    expect(() => buildOutlines(open, barangays, broken((f) => f.push(f[0])))).toThrow(/appears twice/);
    expect(() => buildOutlines(open, barangays, broken((f) => (f[0].properties.adm4_en = "Somewhere Else")))).toThrow(/outline is named "Somewhere Else"/);
    expect(() => buildOutlines(open, barangays, broken((f) => (f[0].geometry.coordinates = [])))).toThrow(/empty or has too few points/);
    expect(() => buildOutlines(open, barangays, broken((f) => f.pop()))).toThrow(/no outline for/);
  });

  it("puts every barangay's label point (where its bubble is drawn) inside its own outline", () => {
    const outside = [LEGAZPI, DARAGA].flatMap((town) =>
      townOutlines(town).barangays.filter((b) => !insideRings(b.rings, b.x, b.y)).map((b) => b.name));
    expect(outside).toEqual([]);
    // the registry centroid of Bgy. 52 - Matanag lies outside its outline, which is why the label points exist
    const matanag = barangays.find((b) => b.name === "Bgy. 52 - Matanag")!;
    const shape = townOutlines(LEGAZPI).barangays.find((b) => b.psgc === matanag.psgc)!;
    const [cx, cy] = townProjector(LEGAZPI)(matanag.lat, matanag.lon);
    expect(insideRings(shape.rings, cx, cy)).toBe(false);
  });

  it("reads the label points, and refuses a file that misses a barangay or has no source", () => {
    expect(loadLabelPoints(barangays).size).toBe(barangays.length);
    const file = path.join(os.tmpdir(), `labels_${process.pid}.csv`);
    try {
      fs.writeFileSync(file, `psgc,name,lat,lon,source\n${barangays[0].psgc},x,13.1,123.7,\n`);
      expect(() => loadLabelPoints(barangays, file)).toThrow(/the source is empty.*no label point for/);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it("takes the smallest count shown from MAP_MIN_SHOWN, never below 3", () => {
    expect(minShownFrom({})).toBe(3);
    expect(minShownFrom({ MAP_MIN_SHOWN: "5" })).toBe(5);
    for (const bad of ["2", "0", "-1", "3.5", "three"]) expect(() => minShownFrom({ MAP_MIN_SHOWN: bad })).toThrow(/3 or more/);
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
