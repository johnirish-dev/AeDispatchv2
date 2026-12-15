import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/db/connection";
import { runMigrations } from "../src/db/migrate";
import { findStaffByUsername } from "../src/db/repositories/userRepo";
import { verifyPassword } from "../src/db/security";
import { createStaff } from "../src/db/repositories/userRepo";
import { addOfficer, disableOfficer, resetPassword, setOfficerTown } from "../src/services/accounts";
import { backupDatabase, backupDue, listBackups } from "../src/services/backup";
import { databaseLabel } from "../src/services/dataLabel";
import { activeModel, installModel, rollbackModel } from "../src/services/modelInstall";
import { Api, TEST_PASSWORD, TEST_USERNAME, startApi } from "./apiHelpers";
import { count, emptyDb } from "./helpers";

// the backup tests load a whole town and take several seconds on a busy laptop
vi.setConfig({ testTimeout: 30_000 });

const MODEL = fs.readFileSync(path.join(__dirname, "..", "data", "models", "SYNTHETIC_model.json"), "utf8");
const edited = (change: (m: Record<string, any>) => void) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const m = JSON.parse(MODEL);
  change(m);
  return JSON.stringify(m);
};

describe("officer accounts", () => {
  it("are made per town with a hashed password, several to a town", () => {
    const db = emptyDb();
    addOfficer(db, { username: "maria", town: "daraga", password: "a long password" });
    addOfficer(db, { username: "jose", town: "Daraga", password: "another password" });
    addOfficer(db, { username: "ana", town: "0500506000", password: "a third password" });
    const maria = findStaffByUsername(db, "maria")!;
    expect(maria.townPsgc).toBe("0500503000");
    expect(maria.passwordHash).not.toContain("a long password");
    expect(() => addOfficer(db, { username: "maria", town: "Daraga", password: "a long password" })).toThrow(/already exists/);
    expect(() => addOfficer(db, { username: "pedro", town: "Atlantis", password: "a long password" })).toThrow(/not a town/);
    expect(() => addOfficer(db, { username: "pedro", town: "Daraga", password: "short" })).toThrow(/at least 8/);
    resetPassword(db, "jose", "a new password");
    expect(verifyPassword("a new password", findStaffByUsername(db, "jose")!.passwordHash)).toBe(true);
  });

  let api: Api;
  beforeAll(async () => {
    api = await startApi();
  });
  afterAll(() => api.close());

  it("a disabled account is signed out at once, and one without a town cannot sign in", async () => {
    const c = await api.officer();
    expect((await c.get("/api/officer/anything")).status).toBe(404);
    disableOfficer(api.db, TEST_USERNAME);
    expect((await c.get("/api/officer/anything")).status).toBe(401);
    expect((await api.client().post("/api/auth/login", { username: TEST_USERNAME, password: TEST_PASSWORD })).status).toBe(401);
    resetPassword(api.db, TEST_USERNAME, TEST_PASSWORD);
    expect((await api.client().post("/api/auth/login", { username: TEST_USERNAME, password: TEST_PASSWORD })).status).toBe(200);

    createStaff(api.db, { username: "old", displayName: "Old", passwordHash: findStaffByUsername(api.db, TEST_USERNAME)!.passwordHash });
    expect((await api.client().post("/api/auth/login", { username: "old", password: TEST_PASSWORD })).status).toBe(403);
    setOfficerTown(api.db, "old", "Daraga");
    expect((await api.client().post("/api/auth/login", { username: "old", password: TEST_PASSWORD })).status).toBe(200);
  });
});

describe("installing a model", () => {
  it("installs the SYNTHETIC file, keeps the one before and goes back to it", () => {
    const db = emptyDb();
    const first = installModel(db, MODEL);
    expect(databaseLabel(db)).toBe("SYNTHETIC");
    expect(installModel(db, MODEL).versionId).toBe(first.versionId);
    const second = installModel(db, edited((m) => (m.intercept -= 1)));
    expect(second.versionId).not.toBe(first.versionId);
    expect(rollbackModel(db).sha256).toBe(first.sha256);
    expect(activeModel(db)!.versionId).toBe(first.versionId);
    expect(count(db, "model_version")).toBe(2);
    expect(() => rollbackModel(emptyDb())).toThrow(/no earlier model/);
  });

  it("takes a file without cut-offs, for ranking only", () => {
    expect(installModel(emptyDb(), edited((m) => (m.cut_offs = null))).model.cut_offs).toBeNull();
  });

  it("refuses a file this app cannot use", () => {
    const db = emptyDb();
    const refused: [string, RegExp][] = [
      ["not json", /not valid JSON/],
      [edited((m) => (m.features = m.features.slice(1))), /features/],
      [edited((m) => (m.scale[0] = 0)), /above 0/],
      [edited((m) => (m.inputs_sha256["towns.csv"] = "0")), /different towns\.csv/],
      [edited((m) => delete m.cut_offs), /cut_offs is missing/],
      [edited((m) => (m.format = 2)), /format/],
    ];
    for (const [text, message] of refused) expect(() => installModel(db, text)).toThrow(message);
    expect(count(db, "model_version")).toBe(0);
  });

  it("never mixes REAL and SYNTHETIC", () => {
    const db = emptyDb();
    installModel(db, MODEL);
    expect(() => installModel(db, edited((m) => (m.data_label = "REAL")))).toThrow(/holds SYNTHETIC/);
  });
});

describe("backups", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aed-backup-"));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("writes a copy that can be opened in place of the database, and keeps the last few", async () => {
    const source = path.join(dir, "live.db");
    const db = openDatabase(source);
    runMigrations(db);
    addOfficer(db, { username: "maria", town: "Daraga", password: "a long password" });
    const out = path.join(dir, "copies");
    expect(backupDue(out)).toBe(true);

    let file = "";
    for (let week = 0; week < 4; week++) file = await backupDatabase(db, out, new Date(Date.UTC(2026, 11, 1 + 7 * week)), 3);
    expect(listBackups(out)).toHaveLength(3);
    expect(listBackups(out)[0].file).toBe(file);
    expect(backupDue(out, new Date("2026-12-23T00:00:00Z"))).toBe(false);
    expect(backupDue(out, new Date("2026-12-30T00:00:00Z"))).toBe(true);
    db.close();

    fs.copyFileSync(file, source); // restoring: the backup takes the database's place
    const restored = openDatabase(source);
    expect(findStaffByUsername(restored, "maria")!.townPsgc).toBe("0500503000");
    restored.close();
  });
});

describe("stored weather", () => {
  it("is never changed or removed", () => {
    const db = emptyDb();
    db.prepare("INSERT INTO weather_fetch (series, fetched_at, request_url, ok) VALUES ('main', 'now', 'url', 1)").run();
    db.prepare("INSERT INTO weather_day VALUES ('main', '2026-11-27', 1, 26, 23, 30, 1)").run();
    expect(() => db.prepare("UPDATE weather_day SET precip_mm = 2").run()).toThrow(/never changed/);
    expect(() => db.prepare("DELETE FROM weather_day").run()).toThrow(/never removed/);
    expect(() => db.prepare("INSERT OR REPLACE INTO weather_day VALUES ('main', '2026-11-27', 5, 26, 23, 30, 1)").run()).toThrow(/never replaced/);
    expect(db.prepare("SELECT precip_mm FROM weather_day").get()).toEqual({ precip_mm: 1 });
  });
});

describe("backups of real data", () => {
  it("are not written into a OneDrive folder", async () => {
    const db = emptyDb();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aed-"));
    const synced = path.join(root, "OneDrive", "backups");
    await expect(backupDatabase(db, path.join(root, "plain"))).resolves.toMatch(/aedispatch-/);
    db.prepare("INSERT INTO database_label (id, data_label, set_at) VALUES (1, 'REAL', '2026-12-15')").run();
    await expect(backupDatabase(db, synced)).rejects.toThrow(/OneDrive/);
    expect(fs.existsSync(synced)).toBe(false);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
