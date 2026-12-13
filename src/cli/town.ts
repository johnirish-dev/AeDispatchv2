// npm run town -- missing-rows --town Daraga --value zero|error [--change yes]
// "zero": a barangay-week without a row means 0 cases (the default). "error": such a file is refused.

import { findTown } from "../services/accounts";
import { setMissingRows } from "../services/caseImport";
import { database, parseArgs, run } from "./common";

run(() => {
  const { action, options } = parseArgs(process.argv.slice(2));
  if (action !== "missing-rows" || !options.town || !["zero", "error"].includes(options.value)) {
    throw new Error("Use: npm run town -- missing-rows --town TOWN --value zero|error [--change yes]");
  }
  const town = findTown(options.town);
  setMissingRows(database(), town.psgc, options.value as "zero" | "error", options.change === "yes");
  console.log(`${town.name}: a missing row now ${options.value === "zero" ? "means 0 cases" : "stops the import"}.`);
});
