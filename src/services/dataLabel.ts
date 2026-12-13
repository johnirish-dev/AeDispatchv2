// One database holds one kind of data. The first case import or model install sets it, so REAL
// cases can never be scored with the SYNTHETIC model.

import type { Db } from "../db/connection";
import { AppError } from "../errors";
import type { DataLabel } from "./ingestion/caseFile";

export function databaseLabel(db: Db): DataLabel | undefined {
  return (db.prepare("SELECT data_label FROM database_label WHERE id = 1").get() as { data_label: DataLabel } | undefined)?.data_label;
}

export function setDatabaseLabel(db: Db, label: DataLabel): void {
  const held = databaseLabel(db);
  if (held && held !== label) throw new AppError(409, `This database holds ${held} data. ${label} data needs its own database.`);
  if (!held) db.prepare("INSERT INTO database_label (id, data_label, set_at) VALUES (1, ?, ?)").run(label, new Date().toISOString());
}
