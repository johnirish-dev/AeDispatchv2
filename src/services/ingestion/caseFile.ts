// Reads a weekly case file by the same rules as model/cases.py, which is the reference:
// tests/fixtures/shared/case_load.json keeps the two in step.
//
//   week,barangay,cases[,purok][,municipality][,data_label]
//
// All or nothing: every problem is collected and the load stops.

import type { Barangay } from "../../registry/barangays";
import { TownNames } from "../../registry/names";
import { purokKey } from "../../registry/puroks";
import type { Town } from "../../registry/towns";
import type { WeekCalendar } from "../../registry/weekCalendar";
import { findTown } from "../accounts";
import { detectDelimiter, parseDelimited } from "./csv";

export type DataLabel = "REAL" | "SYNTHETIC";
/** What a barangay-week without a row means: 0 cases, or a mistake. Chosen per town. */
export type MissingRows = "zero" | "error";

const REQUIRED = ["week", "barangay", "cases"];
const OPTIONAL = ["purok", "municipality", "data_label"];
const MAX_PROBLEMS_SHOWN = 30;
/** A purok name is kept and printed on notices, so it is short and holds no free text. */
const MAX_PUROK = 40;
const PUROK_CHARACTERS = /^[\p{L}\p{M}\p{N} .,'’()/#&–-]*$/u;

export class CaseFileError extends Error {
  constructor(public readonly problems: string[]) {
    const more = problems.length > MAX_PROBLEMS_SHOWN ? `\n  ... and ${problems.length - MAX_PROBLEMS_SHOWN} more` : "";
    super(`${problems.length} problem(s), nothing was loaded:\n  - ${problems.slice(0, MAX_PROBLEMS_SHOWN).join("\n  - ")}${more}`);
    this.name = "CaseFileError";
  }
}

export interface CaseFileContext {
  barangays: Barangay[];
  names: TownNames;
  calendar: WeekCalendar;
  towns: Town[];
  /** The one town this load is for. Rows for another town are refused. */
  town: string;
  dataLabel: DataLabel;
  missingRows: MissingRows;
  /** Leave out other towns' rows instead of refusing them (the SYNTHETIC file holds several towns). */
  skipOtherTowns?: boolean;
}

export interface LoadedCases {
  town: string;
  /** Every barangay of the town for every week from the file's first to its last, by week then code. */
  weeks: { psgc: string; week: string; cases: number }[];
  puroks: { psgc: string; week: string; purok: string; cases: number }[];
  firstWeek: string;
  lastWeek: string;
  rowsInFile: number;
  /** "psgc|week" of the barangay-weeks that had no row. */
  filled: Set<string>;
  filledZeros: number;
  totalCases: number;
  otherTownRows: number;
}

export function readCaseFile(text: string, context: CaseFileContext): LoadedCases {
  const body = text.replace(/^﻿/, "");
  const [first = [], ...records] = parseDelimited(body, detectDelimiter(body));
  const header = first.map((h) => h.trim());
  const missingColumns = REQUIRED.filter((c) => !header.includes(c));
  const unknownColumns = header.filter((c) => !REQUIRED.includes(c) && !OPTIONAL.includes(c));
  const headerProblems = [
    ...(missingColumns.length ? [`missing column(s): ${missingColumns.join(", ")} (expected week,barangay,purok,cases; purok, municipality and data_label are optional)`] : []),
    ...(unknownColumns.length ? [`unknown column(s): ${unknownColumns.join(", ")}`] : []),
  ];
  if (headerProblems.length) throw new CaseFileError(headerProblems);

  const { town, calendar, dataLabel } = context;
  const townName = context.towns.find((t) => t.psgc === town)?.name ?? town;
  const order = new Map(calendar.weeks.map((w, i) => [w.label, i]));
  const problems: string[] = [];
  let otherTownRows = 0;
  const rows: { psgc: string; week: string; purok: string; cases: number }[] = [];
  records.forEach((cells, i) => {
    if (cells.every((c) => c.trim() === "")) return;
    const line = i + 2;
    const cell = (name: string) => cells[header.indexOf(name)] ?? "";
    const before = problems.length;
    const week = cell("week").trim();
    if (!order.has(week)) problems.push(`line ${line}: week "${week}" is not in the week calendar`);
    let rowTown: string | undefined = town;
    if (header.includes("municipality")) {
      try {
        rowTown = findTown(cell("municipality"), context.towns).psgc;
      } catch (err) {
        problems.push(`line ${line}: ${(err as Error).message}`);
        rowTown = undefined;
      }
      if (rowTown !== undefined && rowTown !== town && context.skipOtherTowns) {
        otherTownRows++;
        return;
      }
      if (rowTown !== undefined && rowTown !== town) {
        problems.push(`line ${line}: the row is for another town; this import is for ${townName}`);
        rowTown = undefined;
      }
    }
    const psgc = rowTown === undefined ? undefined : context.names.lookup(cell("barangay"), rowTown);
    if (rowTown !== undefined && psgc === undefined) problems.push(`line ${line}: barangay "${cell("barangay")}" does not match any barangay or alias of ${townName}`);
    const cases = cell("cases").trim();
    if (!/^\d+$/.test(cases)) problems.push(`line ${line}: cases "${cases}" must be a whole number, 0 or more`);
    if (header.includes("data_label") && cell("data_label").trim() !== dataLabel) {
      problems.push(`line ${line}: data_label "${cell("data_label").trim()}" but this database holds ${dataLabel} data`);
    }
    const purok = cell("purok").trim().replace(/\s+/g, " ");
    if ([...purok].length > MAX_PUROK) problems.push(`line ${line}: the purok name is longer than ${MAX_PUROK} characters`);
    else if (!PUROK_CHARACTERS.test(purok)) problems.push(`line ${line}: purok "${purok}" may use letters, numbers, spaces and . , ' - ( ) / # & only`);
    if (problems.length === before && psgc !== undefined) rows.push({ psgc, week, purok, cases: Number(cases) });
  });

  if (rows.length === 0 && problems.length === 0) problems.push(otherTownRows ? `the file has no rows for ${townName}` : "the file has no rows");
  const seen = new Set<string>();
  const kinds = new Map<string, Set<boolean>>();
  for (const r of rows) {
    const key = `${r.psgc}|${r.week}|${purokKey(r.purok)}`;
    if (seen.has(key)) problems.push(`${r.week}, ${r.psgc}${r.purok ? `, ${r.purok}` : ""}: appears more than once`);
    seen.add(key);
    const at = `${r.week}, ${r.psgc}`;
    kinds.set(at, (kinds.get(at) ?? new Set()).add(r.purok !== ""));
  }
  for (const [at, has] of [...kinds].sort(([a], [b]) => a.localeCompare(b))) {
    if (has.size === 2) problems.push(`${at}: has both a barangay total (no purok) and purok rows; the cases would be counted twice`);
  }
  if (problems.length) throw new CaseFileError(problems);

  const positions = rows.map((r) => order.get(r.week)!);
  const weekLabels = calendar.weeks.slice(Math.min(...positions), Math.max(...positions) + 1).map((w) => w.label);
  const members = context.barangays.filter((b) => b.townPsgc === town).map((b) => b.psgc).sort();
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(`${r.psgc}|${r.week}`, (totals.get(`${r.psgc}|${r.week}`) ?? 0) + r.cases);
  const missing = weekLabels.flatMap((week) => members.filter((psgc) => !totals.has(`${psgc}|${week}`)).map((psgc) => ({ psgc, week })));
  if (context.missingRows === "error" && missing.length) {
    throw new CaseFileError(missing.map((m) => `${m.week}: no row for barangay ${m.psgc} (this town is set to refuse missing rows)`));
  }

  const puroks = rows
    .filter((r) => r.purok !== "")
    .sort((a, b) => a.psgc.localeCompare(b.psgc) || a.week.localeCompare(b.week) || (a.purok < b.purok ? -1 : a.purok > b.purok ? 1 : 0));
  return {
    town,
    weeks: weekLabels.flatMap((week) => members.map((psgc) => ({ psgc, week, cases: totals.get(`${psgc}|${week}`) ?? 0 }))),
    puroks,
    firstWeek: weekLabels[0],
    lastWeek: weekLabels[weekLabels.length - 1],
    rowsInFile: rows.length,
    filled: new Set(missing.map((m) => `${m.psgc}|${m.week}`)),
    filledZeros: missing.length,
    totalCases: rows.reduce((sum, r) => sum + r.cases, 0),
    otherTownRows,
  };
}
