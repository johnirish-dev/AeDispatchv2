import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/connection";
import { runMigrations } from "../src/db/migrate";
import { loadBarangays, syncBarangays } from "../src/registry/barangays";
import { TownNames, loadAliases } from "../src/registry/names";
import { purokLookalikeKey } from "../src/registry/puroks";
import { loadTowns } from "../src/registry/towns";
import { WeekCalendar } from "../src/registry/weekCalendar";
import { addOfficer } from "../src/services/accounts";
import { installModel } from "../src/services/modelInstall";
import { checkCases, fileLabel, importCases, setMissingRows } from "../src/services/caseImport";
import { databaseLabel } from "../src/services/dataLabel";
import { CaseFileError, readCaseFile } from "../src/services/ingestion/caseFile";
import { insideOneDrive } from "../src/services/syncedFolder";
import { count, emptyDb } from "./helpers";

// Made-up counts for real barangay names: SYNTHETIC.
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "shared", "case_load.json"), "utf8"));
const DARAGA = "0500503000";
const barangays = loadBarangays();
const context = { barangays, names: new TownNames(barangays, loadAliases()), calendar: WeekCalendar.load(), towns: loadTowns(), town: DARAGA, dataLabel: "SYNTHETIC" as const };

describe("reading a case file (the same results as model/cases.py)", () => {
  for (const c of fixture.cases) {
    it(c.title, () => {
      const read = () => readCaseFile(c.text, { ...context, missingRows: c.missing_rows });
      const want = c.expected;
      if (want.problems !== undefined) {
        try {
          read();
          expect.unreachable();
        } catch (err) {
          // "a missing row is refused" lists every missing barangay-week; Python shows the first ones and the total
          if (c.missing_rows === "error" && want.problems > 1) expect((err as CaseFileError).problems.length).toBeGreaterThan(1);
          else expect((err as CaseFileError).problems).toHaveLength(want.problems);
        }
        return;
      }
      const got = read();
      expect([got.firstWeek, got.lastWeek, got.rowsInFile, got.filledZeros, got.totalCases, got.weeks.length]).toEqual(
        [want.first_week, want.last_week, want.rows_in_file, want.filled_zeros, want.total_cases, want.barangay_weeks]);
      expect(got.weeks.filter((w) => w.cases).map((w) => [w.psgc, w.week, w.cases])).toEqual(want.nonzero);
      expect(got.puroks.map((p) => [p.psgc, p.week, p.purok, p.cases])).toEqual(want.puroks);
    });
  }
});

function setup() {
  const db = emptyDb();
  syncBarangays(db, barangays);
  const id = addOfficer(db, { username: "maria", town: "Daraga", password: "a long password" });
  return { db, officer: { id, townPsgc: DARAGA } };
}
const file = (text: string) => ({ name: "week.csv", text });
const header = "week,barangay,cases\n";
const current = (db: ReturnType<typeof emptyDb>) =>
  db.prepare("SELECT b.name, c.cases FROM current_case_week c JOIN barangay b ON b.psgc = c.psgc WHERE c.cases > 0 ORDER BY b.name").all();

describe("storing a case file", () => {
  it("keeps the replaced counts on record and shows the new ones", () => {
    const { db, officer } = setup();
    const first = importCases(db, officer, file(`${header}2026-W45,Alcala,2\n2026-W45,Alobo,1\n`), "SYNTHETIC");
    expect([first.filledZeros, first.replaced, first.zeroed]).toEqual([52, 0, 0]);
    expect(first.warnings.join()).toMatch(/52 barangay-week/);

    const correction = file(`${header}2026-W45,Alcala,5\n`);
    const check = checkCases(db, officer, correction.text, "SYNTHETIC");
    expect([check.replaced, check.zeroed]).toEqual([2, 1]); // Alobo would drop to 0 only because it has no row
    expect(check.warnings.join()).toMatch(/would become 0/);
    expect(current(db)).toEqual([{ name: "Alcala", cases: 2 }, { name: "Alobo", cases: 1 }]); // checking stores nothing

    // the server side refuses to set a stored count to 0 until that exact list is confirmed
    expect(check.zeroedList).toEqual([{ psgc: "0500503002", name: "Alobo", week: "2026-W45", cases: 1 }]);
    expect(() => importCases(db, officer, correction, "SYNTHETIC")).toThrow(/would become 0/);
    expect(() => importCases(db, officer, correction, "SYNTHETIC", { confirmZero: "something else" })).toThrow(/would become 0/);
    importCases(db, officer, correction, "SYNTHETIC", { confirmZero: check.zeroKey });
    expect(current(db)).toEqual([{ name: "Alcala", cases: 5 }]);
    expect(count(db, "case_week")).toBe(108);
    expect(count(db, "case_import")).toBe(2);
  });

  it("shows only the purok rows of the counts in use", () => {
    const { db, officer } = setup();
    importCases(db, officer, file("week,barangay,purok,cases\n2026-W45,Alcala,1,2\n2026-W45,Alcala,2,1\n"), "SYNTHETIC");
    importCases(db, officer, file("week,barangay,purok,cases\n2026-W45,Alcala,1,4\n"), "SYNTHETIC");
    expect(db.prepare("SELECT purok, cases FROM current_purok_week").all()).toEqual([{ purok: "1", cases: 4 }]);
  });

  it("stores nothing from a bad file, or from another town's rows", () => {
    const { db, officer } = setup();
    expect(() => importCases(db, officer, file(`${header}2026-W45,Alcala,1\n2026-W45,Nowhere,1\n`), "SYNTHETIC")).toThrow(CaseFileError);
    expect(() => importCases(db, officer, file("week,municipality,barangay,cases\n2026-W45,City of Legazpi,Bogtong,1\n"), "SYNTHETIC")).toThrow(/no rows for Daraga/);
    expect(count(db, "case_import")).toBe(0);
    expect(databaseLabel(db)).toBeUndefined();
  });

  it("holds one kind of data", () => {
    const { db, officer } = setup();
    importCases(db, officer, file(`${header}2026-W45,Alcala,1\n`), "SYNTHETIC");
    expect(() => importCases(db, officer, file(`${header}2026-W46,Alcala,1\n`), "REAL")).toThrow(/holds SYNTHETIC/);
  });

  it("follows the town's missing-row setting, chosen once", () => {
    const { db, officer } = setup();
    setMissingRows(db, DARAGA, "error");
    expect(() => importCases(db, officer, file(`${header}2026-W45,Alcala,1\n`), "SYNTHETIC")).toThrow(/refuse missing rows/);
    expect(() => setMissingRows(db, DARAGA, "zero")).toThrow(/already set/);
    setMissingRows(db, DARAGA, "zero", true);
    expect(importCases(db, officer, file(`${header}2026-W45,Alcala,1\n`), "SYNTHETIC").filledZeros).toBe(53);
  });
});

describe("purok names", () => {
  const puroks = "week,barangay,purok,cases\n";

  it("names the barangay whose registered purok count is ignored, with stored names counted too", () => {
    const { db, officer } = setup();
    const purokCounts = new Map([["0500503001", 2], ["0500503002", 2]]);
    const first = importCases(db, officer, file(`${puroks}2026-W45,Alcala,Purok 1,1\n2026-W45,Alcala,Purok 2,1\n2026-W45,Alobo,Purok 1,1\n`), "SYNTHETIC", { purokCounts });
    expect(first.purokCountIgnored).toEqual([]);
    // another spelling of purok 1 in other letter case and spacing is the same purok; purok 3 is a third one
    const same = checkCases(db, officer, `${puroks}2026-W46,Alcala,  PUROK   1 ,1\n`, "SYNTHETIC", purokCounts);
    expect(same.purokCountIgnored).toEqual([]);
    const third = checkCases(db, officer, `${puroks}2026-W46,Alcala,Purok 3,1\n`, "SYNTHETIC", purokCounts);
    expect(third.purokCountIgnored).toEqual([{ psgc: "0500503001", name: "Alcala", registered: 2, used: 3 }]);
    expect(third.warnings.join()).toMatch(/Alcala: the registered number of puroks \(2\)/);
  });

  it("flags names that look alike, counts them apart, and ignores rows the file replaces", () => {
    const { db, officer } = setup();
    importCases(db, officer, file(`${puroks}2026-W45,Alcala,Purok 1,1\n`), "SYNTHETIC");
    const check = checkCases(db, officer, `${puroks}2026-W46,Alcala,1,2\n2026-W46,Alobo,1A,1\n2026-W46,Alobo,1B,1\n`, "SYNTHETIC");
    expect(check.purokLookalikes).toEqual([{ psgc: "0500503001", name: "Alcala", names: ["1", "Purok 1"] }]);
    // the W45 spelling is replaced by the corrected week, so nothing is left to flag
    const corrected = checkCases(db, officer, `${puroks}2026-W45,Alcala,1,1\n`, "SYNTHETIC");
    expect(corrected.purokLookalikes).toEqual([]);
  });

  it("flags only a leading purok word, punctuation, spacing and leading zeros", () => {
    for (const name of ["Purok 1", "prk. 1", "P-1", "P1", "Purok No. 1", "01", "Purok-01"]) expect(purokLookalikeKey(name)).toBe("1");
    expect(["Purok 1A", "1 a"].map(purokLookalikeKey)).toEqual(["1a", "1a"]);
    for (const name of ["Zone 1", "Purok I", "Proper", "Pag-asa", "10", "Purok"]) expect(purokLookalikeKey(name)).not.toBe("1");
    expect(purokLookalikeKey("Purok")).toBe("purok");
    expect(purokLookalikeKey("Proper")).toBe("proper");
  });
});

describe("real data and OneDrive", () => {
  it("recognises a OneDrive folder", () => {
    const none = {};
    expect(insideOneDrive("C:/Users/x/OneDrive/Desktop/aed.db", none)).toBe(true);
    expect(insideOneDrive("C:/Users/x/OneDrive - Some School/backups", none)).toBe(true);
    expect(insideOneDrive(path.join(os.tmpdir(), "named-otherwise", "a.db"), { OneDrive: path.join(os.tmpdir(), "named-otherwise") })).toBe(true);
    expect(insideOneDrive("C:/AeDispatchData/aedispatch.db", none)).toBe(false);
    expect(insideOneDrive("C:/AeDispatchData/OneDriveNotes/a.db", none)).toBe(false);
  });

  it("refuses REAL cases while the database or the backup folder is inside it", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aed-sync-"));
    const synced = path.join(root, "OneDrive");
    fs.mkdirSync(synced);
    const before = process.env.BACKUP_DIR;
    const tryImport = (dbFile: string, backups: string) => {
      process.env.BACKUP_DIR = backups;
      const db = openDatabase(dbFile);
      try {
        runMigrations(db);
        syncBarangays(db, barangays);
        const id = addOfficer(db, { username: `u${Math.random().toString(36).slice(2, 8)}`, town: "Daraga", password: "a long password" });
        return importCases(db, { id, townPsgc: DARAGA }, file(`${header}2026-W45,Alcala,1\n`), "REAL").totalCases;
      } finally {
        db.close();
      }
    };
    try {
      expect(() => tryImport(path.join(synced, "a.db"), "")).toThrow(/database .* inside OneDrive: move it and set DB_PATH/);
      expect(() => tryImport(path.join(root, "b.db"), path.join(synced, "backups"))).toThrow(/backup folder .* set BACKUP_DIR/);
      expect(tryImport(path.join(root, "c.db"), path.join(root, "backups"))).toBe(1);
    } finally {
      if (before === undefined) delete process.env.BACKUP_DIR;
      else process.env.BACKUP_DIR = before;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the label and the other towns of a file", () => {
  it("takes the label from the file or as given, never assumed", () => {
    expect(fileLabel("week,barangay,cases,data_label\n2026-W45,Alcala,1,SYNTHETIC\n")).toBe("SYNTHETIC");
    expect(fileLabel("week,barangay,cases\n", "REAL")).toBe("REAL");
    expect(() => fileLabel("week,barangay,cases\n2026-W45,Alcala,1\n")).toThrow(/REAL or SYNTHETIC/);
    expect(() => fileLabel("week,barangay,cases,data_label\n2026-W45,Alcala,1,SYNTHETIC\n", "REAL")).toThrow(/says SYNTHETIC/);
  });

  it("takes only the officer's town from a SYNTHETIC file, and refuses other towns in a REAL one", () => {
    const { db, officer } = setup();
    const both = "week,municipality,barangay,cases\n2026-W45,Daraga,Alcala,1\n2026-W45,City of Legazpi,Bogtong,2\n";
    const got = importCases(db, officer, file(both), "SYNTHETIC");
    expect([got.totalCases, got.otherTownRows]).toEqual([1, 1]);
    const real = setup();
    expect(() => checkCases(real.db, real.officer, both, "REAL")).toThrow(/another town/);
  });

  it("does not install a REAL model while the backups would be in OneDrive", () => {
    const model = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "models", "SYNTHETIC_model.json"), "utf8"));
    const before = process.env.BACKUP_DIR;
    process.env.BACKUP_DIR = path.join(os.tmpdir(), "OneDrive", "backups");
    try {
      const real = JSON.stringify({ ...model, data_label: "REAL" });
      expect(() => installModel(emptyDb(), real)).toThrow(/REAL model cannot be installed: the backup folder/);
      expect(installModel(emptyDb(), JSON.stringify(model)).model.data_label).toBe("SYNTHETIC");
    } finally {
      if (before === undefined) delete process.env.BACKUP_DIR;
      else process.env.BACKUP_DIR = before;
    }
  });
});
