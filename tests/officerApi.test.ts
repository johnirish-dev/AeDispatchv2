import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createStaff } from "../src/db/repositories/userRepo";
import { hashPassword } from "../src/db/security";
import { loadBarangays, syncBarangays } from "../src/registry/barangays";
import { installModel } from "../src/services/modelInstall";
import { Api, Client, startApi, TEST_PASSWORD } from "./apiHelpers";

// these tests load a whole town and take several seconds on a busy laptop
vi.setConfig({ testTimeout: 30_000 });

// The officer routes: signed in only, and only the officer's own town.

const HEADER = "week,barangay,cases\n";
const csv = { "content-type": "text/csv" };

describe("case import over the API", () => {
  let api: Api;
  let daraga: Client;
  let legazpi: Client;

  beforeAll(async () => {
    api = await startApi();
    syncBarangays(api.db, loadBarangays());
    createStaff(api.db, { username: "ana", displayName: "Ana (test)", passwordHash: hashPassword(TEST_PASSWORD), townPsgc: "0500506000" });
    daraga = await api.officer();
    legazpi = api.client();
    await legazpi.post("/api/auth/login", { username: "ana", password: TEST_PASSWORD });
  });
  afterAll(() => api.close());

  const check = (c: Client, body: string, q = "label=SYNTHETIC") => c.request("POST", `/api/officer/cases/check?${q}`, body, csv);
  const send = (c: Client, body: string, q = "label=SYNTHETIC&name=a.csv") => c.request("POST", `/api/officer/cases/import?${q}`, body, csv);

  it("is for signed-in officers only", async () => {
    const stranger = api.client();
    for (const res of [await stranger.get("/api/officer/cases"), await check(stranger, HEADER), await send(stranger, HEADER)]) {
      expect(res.status).toBe(401);
    }
  });

  it("tells the pages the officer's town", async () => {
    expect((await legazpi.get("/api/auth/me")).body).toMatchObject({ town: { name: "City of Legazpi" }, dataLabel: null });
  });

  it("checks without storing, imports, and shows each town only its own imports", async () => {
    const file = `${HEADER}2026-W45,Alcala,2\n2026-W45,Alobo,1\n`;
    expect((await check(daraga, file)).body).toMatchObject({ label: "SYNTHETIC", totalCases: 3, filledZeros: 52, zeroedList: [] });
    expect((await daraga.get("/api/officer/cases")).body.imports).toEqual([]);
    const done = await send(daraga, file);
    expect(done.status).toBe(200);
    expect(done.body.scoring.status).toBe("not_scored"); // no model is installed here
    expect((await daraga.get("/api/officer/cases")).body).toMatchObject({ label: "SYNTHETIC", imports: [{ fileName: "a.csv", totalCases: 3 }] });
    expect((await legazpi.get("/api/officer/cases")).body.imports).toEqual([]);
  });

  it("takes no town from the request and refuses another town's barangay", async () => {
    const res = await send(legazpi, `${HEADER}2026-W45,Alcala,2\n`, "label=SYNTHETIC&town=0500503000&townPsgc=0500503000");
    expect(res.status).toBe(400);
    expect(res.body.problems[0]).toMatch(/does not match any barangay or alias of City of Legazpi/);
  });

  it("sets stored counts to 0 only after that list is confirmed", async () => {
    const correction = `${HEADER}2026-W45,Alcala,4\n`;
    const looked = (await check(daraga, correction)).body;
    expect(looked.zeroedList).toMatchObject([{ name: "Alobo", week: "2026-W45", cases: 1 }]);
    const refused = await send(daraga, correction);
    expect(refused.status).toBe(409);
    expect((await daraga.get("/api/officer/cases")).body.imports).toHaveLength(1);
    expect((await send(daraga, correction, `label=SYNTHETIC&confirmZero=${looked.zeroKey}`)).status).toBe(200);
  });

  it("names the barangays in its problems", async () => {
    const res = await check(daraga, "week,barangay,purok,cases\n2026-W45,Alcala,,1\n2026-W45,Alcala,2,1\n");
    expect(res.body.problems).toEqual(["2026-W45, Alcala: has both a barangay total (no purok) and purok rows; the cases would be counted twice"]);
  });

  it("takes a file of several megabytes, only on the import routes", async () => {
    const blank = (mb: number) => `${" ".repeat(1023)}\n`.repeat(mb * 1024); // skipped as empty rows
    expect((await check(daraga, HEADER + "2026-W45,Alcala,1\n" + blank(3))).status).toBe(200);
    expect((await check(daraga, HEADER + blank(11))).status).toBe(413);
    expect((await daraga.post("/api/auth/confirm", { password: "x".repeat(3 * 1024 * 1024) })).status).toBe(413);
  });

  it("refuses a file that is not sent as text/csv", async () => {
    expect((await daraga.post("/api/officer/cases/check", { text: HEADER })).status).toBe(400);
  });
});

describe("the dashboard and queue over the API", () => {
  const DARAGA = "0500503000";
  const LEGAZPI = "0500506000";
  const barangays = loadBarangays();
  let api: Api;
  let daraga: Client;
  let legazpi: Client;

  /** SYNTHETIC: eight weeks for every barangay of a town, with a cluster in its first two. */
  const file = (town: string) => {
    const mine = barangays.filter((b) => b.townPsgc === town);
    const weeks = Array.from({ length: 12 }, (_, i) => `2026-W${String(i + 9).padStart(2, "0")}`);
    return HEADER + weeks.flatMap((w) => mine.map((b, i) => `${w},"${b.name}",${w === "2026-W20" && i < 2 ? 4 : 0}`)).join("\n") + "\n";
  };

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
    expect((await api.client().get("/api/officer/overview")).status).toBe(401);
  });

  it("keeps the decision routes to signed-in officers and their own town", async () => {
    const theirs = barangays.find((b) => b.townPsgc === LEGAZPI)!.psgc;
    const stranger = api.client();
    for (const res of [
      await stranger.get("/api/officer/decisions"), await stranger.post("/api/officer/decisions"), await stranger.get(`/api/officer/barangays/${theirs}`),
      await stranger.post(`/api/officer/barangays/${theirs}/team-visit`), await stranger.post("/api/officer/actions/1/status"),
    ]) expect(res.status).toBe(401);
    expect((await daraga.get(`/api/officer/barangays/${theirs}`)).status).toBe(404);
    expect((await daraga.get("/api/officer/barangays/nothing")).status).toBe(404);
    expect((await daraga.post("/api/officer/actions/1/status", { status: "done" })).status).toBe(404);
    expect((await daraga.post("/api/officer/decisions", { week: "2026-W01", psgcs: [], decision: "confirmed" })).status).toBe(400);
    expect((await daraga.post("/api/officer/decisions", { week: "2026-W01", psgcs: ["0500503001"], decision: "maybe" })).status).toBe(400);
  });

  it("sends the server clock with the overview, for the dashboard's date and time", async () => {
    const before = Date.now();
    const res = await daraga.get("/api/officer/overview");
    expect(res.status).toBe(200);
    expect(Math.abs(Date.parse(res.body.asOf) - before)).toBeLessThan(5000);
  });

  it("shows each officer only their own town, whatever the request says, and writes nothing", async () => {
    for (const [client, town] of [[daraga, DARAGA], [legazpi, LEGAZPI]] as const) {
      await client.request("POST", "/api/officer/cases/import?label=SYNTHETIC&name=a.csv", file(town), csv);
    }
    const runs = () => (api.db.prepare("SELECT COUNT(*) AS n FROM score_run").get() as { n: number }).n;
    const before = runs();
    expect(before).toBeGreaterThan(0);
    for (const [client, town, other] of [[daraga, DARAGA, LEGAZPI], [legazpi, LEGAZPI, DARAGA]] as const) {
      const res = await client.get(`/api/officer/overview?town=${other}&townPsgc=${other}`);
      expect(res.status).toBe(200);
      expect(res.body.town.psgc).toBe(town);
      const own = new Set(barangays.filter((b) => b.townPsgc === town).map((b) => b.psgc));
      const rows = [...res.body.clusters, ...res.body.scores.tier1, ...res.body.scores.ranked, ...res.body.scores.notScored];
      expect(res.body.clusters.length).toBe(2);
      expect(rows.length).toBeGreaterThan(own.size - 1);
      expect(rows.filter((r: { psgc: string }) => !own.has(r.psgc))).toEqual([]);
    }
    expect(runs()).toBe(before);
  });
});
