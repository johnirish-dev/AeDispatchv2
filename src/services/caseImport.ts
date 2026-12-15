// Stores a case file for the signed-in officer's own town. `checkCases` shows what an import
// would do; `importCases` does it, or nothing.

import { createHash } from "node:crypto";
import type { Db } from "../db/connection";
import { AppError } from "../errors";
import { listBarangays } from "../registry/barangays";
import { loadPurokCounts, purokKey, purokLookalikeKey } from "../registry/puroks";
import { TownNames, loadAliases } from "../registry/names";
import { loadTowns } from "../registry/towns";
import { WeekCalendar } from "../registry/weekCalendar";
import { LoadedCases, MissingRows, readCaseFile } from "./ingestion/caseFile";
import type { DataLabel } from "./ingestion/caseFile";
import { databaseLabel, setDatabaseLabel } from "./dataLabel";
import { detectDelimiter, parseDelimited } from "./ingestion/csv";
import { refuseSyncedFolders } from "./syncedFolder";

export interface Officer {
  id: number;
  townPsgc: string;
}

/** A stored count that would become 0 only because the file has no row for that barangay and week. */
export interface Zeroed {
  psgc: string;
  name: string;
  week: string;
  cases: number;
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
  /** Which ones, and the key an import must give back to set them to 0. */
  zeroedList: Zeroed[];
  zeroKey: string;
  /** Rows of other towns left out of a SYNTHETIC file. */
  otherTownRows: number;
  /** Barangays whose registered purok count is smaller than the purok names in the cases. */
  purokCountIgnored: { psgc: string; name: string; registered: number; used: number }[];
  /** Names that look like one purok written two ways; they are counted apart. */
  purokLookalikes: { psgc: string; name: string; names: string[] }[];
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

interface Planned {
  loaded: LoadedCases;
  label: DataLabel;
  check: CaseCheck;
}

/**
 * What the officer should correct about purok names, over the cases as they would be after this import:
 * a registered purok count smaller than the names in use (the cluster rule ignores it), and names that
 * look like one purok written two ways (they stay two; nothing is guessed).
 */
function purokWarnings(db: Db, loaded: LoadedCases, nameOf: Map<string, string>, purokCounts: Map<string, number>) {
  const own = new Set(loaded.weeks.map((r) => r.psgc));
  const replacedWeeks = new Set(loaded.weeks.map((r) => `${r.psgc}|${r.week}`));
  const stored = db.prepare("SELECT psgc, week, purok FROM current_purok_week ORDER BY week").all() as { psgc: string; week: string; purok: string }[];
  const after = [...stored.filter((r) => own.has(r.psgc) && !replacedWeeks.has(`${r.psgc}|${r.week}`)), ...loaded.puroks];
  // barangay -> grouping name -> the spelling last seen
  const puroks = new Map<string, Map<string, string>>();
  for (const r of after) (puroks.get(r.psgc) ?? puroks.set(r.psgc, new Map()).get(r.psgc)!).set(purokKey(r.purok), r.purok);

  const purokCountIgnored: CaseCheck["purokCountIgnored"] = [];
  const purokLookalikes: CaseCheck["purokLookalikes"] = [];
  for (const [psgc, names] of puroks) {
    const name = nameOf.get(psgc)!;
    const registered = purokCounts.get(psgc);
    if (registered !== undefined && names.size > registered) purokCountIgnored.push({ psgc, name, registered, used: names.size });
    const alike = new Map<string, string[]>();
    for (const spelling of names.values()) (alike.get(purokLookalikeKey(spelling)) ?? alike.set(purokLookalikeKey(spelling), []).get(purokLookalikeKey(spelling))!).push(spelling);
    for (const group of alike.values()) if (group.length > 1) purokLookalikes.push({ psgc, name, names: group.sort() });
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return { purokCountIgnored: purokCountIgnored.sort(byName), purokLookalikes: purokLookalikes.sort(byName) };
}

function plan(db: Db, officer: Officer, text: string, label: DataLabel, purokCounts: Map<string, number> = loadPurokCounts()): Planned {
  const towns = loadTowns();
  if (!towns.some((t) => t.psgc === officer.townPsgc)) throw new AppError(403, "This account has no town.");
  if (label === "REAL") refuseSyncedFolders(db, "Real data cannot be imported");
  const held = databaseLabel(db);
  if (held && held !== label) throw new AppError(409, `This database holds ${held} data. ${label} data needs its own database.`);
  const barangays = listBarangays(db);
  const names = new TownNames(barangays, loadAliases());
  const loaded = readCaseFile(text, {
    barangays, names, calendar: WeekCalendar.load(), towns, town: officer.townPsgc, dataLabel: label,
    missingRows: missingRowsOf(db, officer.townPsgc),
    skipOtherTowns: label === "SYNTHETIC",
  });

  const current = db.prepare("SELECT cases FROM current_case_week WHERE psgc = ? AND week = ?");
  let replaced = 0;
  const zeroedList: Zeroed[] = [];
  const nameOf = new Map(barangays.map((b) => [b.psgc, b.name]));
  for (const row of loaded.weeks) {
    const old = current.get(row.psgc, row.week) as { cases: number } | undefined;
    if (!old || old.cases === row.cases) continue;
    replaced++;
    if (loaded.filled.has(`${row.psgc}|${row.week}`)) zeroedList.push({ psgc: row.psgc, name: nameOf.get(row.psgc)!, week: row.week, cases: old.cases });
  }
  zeroedList.sort((a, b) => a.name.localeCompare(b.name) || a.week.localeCompare(b.week));
  const zeroed = zeroedList.length;
  const zeroKey = createHash("sha256").update(zeroedList.map((z) => `${z.psgc}|${z.week}|${z.cases}`).join()).digest("hex");
  const { purokCountIgnored, purokLookalikes } = purokWarnings(db, loaded, nameOf, purokCounts);
  const warnings = [
    ...purokCountIgnored.map((p) => `${p.name}: the registered number of puroks (${p.registered}) is smaller than the ${p.used} purok names in the cases, so it is not used. Correct data/registry/barangay_puroks.csv.`),
    ...purokLookalikes.map((p) => `${p.name}: ${p.names.map((n) => `"${n}"`).join(" and ")} are counted as different puroks. If they are one, write it the same way in every row.`),
  ];
  if (loaded.filledZeros) warnings.push(`${loaded.filledZeros} barangay-week(s) had no row and are taken as 0 cases.`);
  if (zeroed) warnings.push(`${zeroed} stored count(s) would become 0 because the file has no row for them. Send the whole week, not only the corrected barangays.`);
  const { firstWeek, lastWeek, rowsInFile, totalCases, filledZeros, otherTownRows } = loaded;
  return { loaded, label, check: { firstWeek, lastWeek, rowsInFile, totalCases, filledZeros, replaced, zeroed, zeroedList, zeroKey, otherTownRows, warnings, purokCountIgnored, purokLookalikes } };
}

/** REAL or SYNTHETIC, from the file's data_label column or as given; never assumed. */
export function fileLabel(text: string, given?: string): DataLabel {
  const body = text.replace(/^\uFEFF/, "");
  const [header = [], ...records] = parseDelimited(body, detectDelimiter(body));
  const column = header.map((h) => h.trim()).indexOf("data_label");
  const inFile = column < 0 ? undefined : records.find((r) => r.some((cell) => cell.trim() !== ""))?.[column]?.trim();
  const label = inFile || given;
  if (label !== "REAL" && label !== "SYNTHETIC") throw new AppError(400, "Say what the file holds, REAL or SYNTHETIC, or give it a data_label column.");
  if (given && given !== label) throw new AppError(400, `The file says ${label}, not ${given}.`);
  return label;
}

export function checkCases(db: Db, officer: Officer, text: string, label: DataLabel, purokCounts?: Map<string, number>): CaseCheck {
  return plan(db, officer, text, label, purokCounts).check;
}

export function importCases(
  db: Db,
  officer: Officer,
  file: { name: string; text: string },
  label: DataLabel,
  /** `confirmZero`: the `zeroKey` of a check, where the officer accepts that those counts become 0. */
  options: { at?: Date; confirmZero?: string; purokCounts?: Map<string, number> } = {},
): CaseCheck & { importId: number } {
  const at = options.at ?? new Date();
  return db.transaction(() => {
    const { loaded, check } = plan(db, officer, file.text, label, options.purokCounts);
    if (check.zeroed && options.confirmZero !== check.zeroKey) {
      throw new AppError(409, `${check.zeroed} stored count(s) would become 0. Confirm that first.`, { check });
    }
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
