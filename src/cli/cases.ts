// npm run cases -- import FILE --username NAME [--label REAL|SYNTHETIC] [--zero-missing yes]
// npm run cases -- check  FILE --username NAME          shows what an import would do
// Cases are stored for the officer's own town. From the SYNTHETIC file, which holds several towns,
// only that town's rows are taken.

import fs from "node:fs";
import path from "node:path";
import { findStaffByUsername } from "../db/repositories/userRepo";
import { checkCases, fileLabel, importCases } from "../services/caseImport";
import { refresh } from "../services/refresh";
import { database, parseArgs, run } from "./common";

run(async () => {
  const { action, target, options } = parseArgs(process.argv.slice(2));
  if (!["import", "check"].includes(action) || !target || !options.username) {
    throw new Error("Use: npm run cases -- import|check FILE --username NAME [--label REAL|SYNTHETIC] [--zero-missing yes]");
  }
  const db = database();
  const staff = findStaffByUsername(db, options.username);
  if (!staff?.active || !staff.townPsgc) throw new Error(`"${options.username}" is not an active officer account with a town.`);
  const officer = { id: staff.id, townPsgc: staff.townPsgc };
  const text = fs.readFileSync(target, "utf8");
  const label = fileLabel(text, options.label);
  const check = checkCases(db, officer, text, label);
  console.log(`${label}: ${check.firstWeek} to ${check.lastWeek}, ${check.rowsInFile} rows, ${check.totalCases} cases.`);
  if (check.otherTownRows) console.log(`${check.otherTownRows} row(s) of other towns are left out.`);
  for (const warning of check.warnings) console.log(`Warning: ${warning}`);
  if (action === "check") return;
  if (check.zeroed && options["zero-missing"] !== "yes") {
    throw new Error("Nothing was imported. To set those counts to 0, add --zero-missing yes.");
  }
  importCases(db, officer, { name: path.basename(target), text }, label, { confirmZero: check.zeroKey });
  console.log("Imported.");
  await refresh(db, (line) => console.log(line));
});
