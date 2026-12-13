// npm run model -- install path/to/REAL_model.json
// npm run model -- rollback
// npm run model -- show

import fs from "node:fs";
import { activeModel, installModel, rollbackModel, ActiveModel } from "../services/modelInstall";
import { database, parseArgs, run } from "./common";

const describe = (m: ActiveModel) =>
  `${m.model.data_label} model ${m.sha256.slice(0, 12)}, ${m.model.cut_offs ? `${m.model.cut_offs.status} cut-offs` : "no cut-offs (ranking only)"}`;

run(() => {
  const { action, target } = parseArgs(process.argv.slice(2));
  if (!["install", "rollback", "show"].includes(action) || (action === "install" && !target)) {
    throw new Error("Use: npm run model -- install FILE | rollback | show");
  }
  const db = database();
  if (action === "install") console.log(`In use: ${describe(installModel(db, fs.readFileSync(target, "utf8")))}.`);
  else if (action === "rollback") console.log(`In use again: ${describe(rollbackModel(db))}.`);
  else {
    const active = activeModel(db);
    console.log(active ? `In use: ${describe(active)}.` : "No model is installed.");
  }
});
