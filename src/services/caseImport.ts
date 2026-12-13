// Stores a case file for the signed-in officer's own town. `checkCases` shows what an import
// would do; `importCases` does it, or nothing.

import { createHash } from "node:crypto";
import type { Db } from "../db/connection";
import { AppError } from "../errors";
import { listBarangays } from "../registry/barangays";
import { TownNames, loadAliases } from "../registry/names";
import { loadTowns } from "../registry/towns";
import { WeekCalendar } from "../registry/weekCalendar";
import { LoadedCases, MissingRows, readCaseFile } from "./ingestion/caseFile";
import type { DataLabel } from "./ingestion/caseFile";
import { databaseLabel, setDatabaseLabel } from "./dataLabel";
import { insideOneDrive } from "./syncedFolder";

export interface Officer {
  id: number;
  townPsgc: string;
}

export interface CaseCheck {
  firstWeek: string;
  lastWeek: string;
  rowsInFile: number;
  totalCases: number;
  /** Barangay-weeks without a row, taken as 0 cases. */
  filledZeros: number;
  /** Barangay-weeks already stored whose count this file changes. */
  replaced: number;
  /** Of those, how many go from some cases to 0 only because the file has no row for them. */
  zeroed: number;
  warnings: string[];
}

/** Default "zero": a barangay-week without a row means no cases. */
export function missingRowsOf(db: Db, townPsgc: string): MissingRows {
  const row = db.prepare("SELECT missing_rows FROM town_setting WHERE town_psgc = ?").get(townPsgc) as { missing_rows: MissingRows } | undefined;
  return row?.missing_rows ?? "zero";
}

/** Chosen once at setup; changing it later must be asked for. */
export function setMissingRows(db: Db, townPsgc: string, value: MissingRows, change = false): void {
  const old = db.prepare("SELECT missing_rows FROM town_setting WHERE town_psgc = ?").get(townPsgc) as { missing_rows: MissingRows } | undefined;
  if (old && old.missing_rows !== value && !change) throw new AppError(409, `This town is already set to "${old.missing_rows}".`);
  db.prepare(
    `INSERT INTO town_setting (town_psgc, missing_rows, set_at) VALUES (?, ?, ?)
     ON CONFLICT(town_psgc) DO UPDATE SET missing_rows = excluded.missing_rows, set_at = excluded.set_at`,
  ).run(townPsgc, value, new Date().toISOString());
}

/** REAL cases are refused while the database or the backups would be synced to OneDrive. */
function refuseSyncedFolders(db: Db): void {
  const places = [
    ["database", "DB_PATH", db.memory ? "" : db.name],
    ["backup folder", "BACKUP_DIR", process.env.BACKUP_DIR ?? ""],
  ].filter(([, , place]) => place !== "" && insideOneDrive(place));
  if (places.length) {
    const list = places.map(([what, setting, place]) => `the ${what} (${place}) is inside OneDrive: move it and set ${setting} in .env`);
    throw new AppError(409, `Real data cannot be imported: ${list.join("; ")}.`);
  }
}

interface Planned {
  loaded: LoadedCases;
  label: DataLabel;
  check: CaseCheck;
}

function plan(db: Db, officer: Officer, text: string, label: DataLabel): Planned {
  const towns = loadTowns();
  if (!towns.some((t) => t.psgc === officer.townPsgc)) throw new AppError(403, "This account has no town.");
  if (label === "REAL") refuseSyncedFolders(db);
  const held = databaseLabel(db);
  if (held && held !== label) throw new AppError(409, `This database holds ${held} data. ${label} data needs its own database.`);
  const barangays = listBarangays(db);
  const names = new TownNames(barangays, loadAliases());
  const loaded = readCaseFile(text, {
    barangays, names, calendar: WeekCalendar.load(), towns, town: officer.townPsgc, dataLabel: label,
    missingRows: missingRowsOf(db, officer.townPsgc),
  });

  const current = db.prepare("SELECT cases FROM current_case_week WHERE psgc = ? AND week = ?");
  let replaced = 0;
  let zeroed = 0;
  for (const row of loaded.weeks) {
    const old = current.get(row.psgc, row.week) as { cases: number } | undefined;
    if (!old || old.cases === row.cases) continue;
    replaced++;
    if (loaded.filled.has(`${row.psgc}|${row.week}`)) zeroed++;
  }
  const warnings = [];
  if (loaded.filledZeros) warnings.push(`${loaded.filledZeros} barangay-week(s) had no row and are taken as 0 cases.`);
  if (zeroed) warnings.push(`${zeroed} stored count(s) would become 0 because the file has no row for them. Send the whole week, not only the corrected barangays.`);
  const { firstWeek, lastWeek, rowsInFile, totalCases, filledZeros } = loaded;
  return { loaded, label, check: { firstWeek, lastWeek, rowsInFile, totalCases, filledZeros, replaced, zeroed, warnings } };
}

export function checkCases(db: Db, officer: Officer, text: string, label: DataLabel): CaseCheck {
  return plan(db, officer, text, label).check;
}

export function importCases(db: Db, officer: Officer, file: { name: string; text: string }, label: DataLabel, at = new Date()): CaseCheck & { importId: number } {
  return db.transaction(() => {
    const { loaded, check } = plan(db, officer, file.text, label);
    setDatabaseLabel(db, label);
    const importId = Number(
      db.prepare(
        `INSERT INTO case_import (town_psgc, file_name, file_sha256, first_week, last_week, rows_in_file, total_cases, filled_zeros, replaced, zeroed, imported_by, imported_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(loaded.town, file.name, createHash("sha256").update(file.text).digest("hex"), loaded.firstWeek, loaded.lastWeek,
        loaded.rowsInFile, loaded.totalCases, loaded.filledZeros, check.replaced, check.zeroed, officer.id, at.toISOString()).lastInsertRowid,
    );
    const week = db.prepare("INSERT INTO case_week (import_id, psgc, week, cases) VALUES (?, ?, ?, ?)");
    for (const r of loaded.weeks) week.run(importId, r.psgc, r.week, r.cases);
    const purok = db.prepare("INSERT INTO purok_week (import_id, psgc, week, purok, cases) VALUES (?, ?, ?, ?, ?)");
    for (const r of loaded.puroks) purok.run(importId, r.psgc, r.week, r.purok, r.cases);
    return { ...check, importId };
  })();
}
