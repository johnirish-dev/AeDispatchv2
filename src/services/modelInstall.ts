// Installing a model file delivered by the team. It is checked against this app before it is used,
// kept in the database, and the one before it can be brought back. Levels change only here.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "../db/connection";
import { AppError } from "../errors";
import { BARANGAYS_FILE, REGISTRY_DIR, TOWNS_FILE } from "../registry/files";
import { loadTowns } from "../registry/towns";
import { setDatabaseLabel } from "./dataLabel";
import { refuseSyncedFolders } from "./syncedFolder";

export const MODEL_FORMAT = 1;

/** The features this app computes, in the order of model/features.py. */
export const FEATURES = [
  "cases_latest", "rate_4w", "change_4w", "neighbour_rate_4w", "season_sin", "season_cos",
  "rain_1_4", "rain_5_8", "temp_1_4", "temp_5_8", "log_population", "log_density",
] as const;

/** The registry files a model was built on: neighbour and population features depend on them. */
export const MODEL_INPUTS: Record<string, string> = {
  "barangays.csv": BARANGAYS_FILE,
  "towns.csv": TOWNS_FILE,
  "barangay_adjacency.csv": path.join(REGISTRY_DIR, "barangay_adjacency.csv"),
};

export interface ModelFile {
  format: number;
  data_label: "REAL" | "SYNTHETIC";
  features: string[];
  mean: number[];
  scale: number[];
  coefficients: number[];
  intercept: number;
  cut_offs: { status: string; moderate: number; elevated: number; high: number; tier1_from?: string } | null;
  towns: Record<string, { name: string; reporting_delay_weeks: number }>;
  inputs_sha256: Record<string, string>;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v);

/** Every reason this app cannot use the file; empty when it can. */
export function modelProblems(model: ModelFile): string[] {
  const problems: string[] = [];
  if (model.format !== MODEL_FORMAT) problems.push(`format ${model.format}; this app reads format ${MODEL_FORMAT}`);
  if (model.data_label !== "REAL" && model.data_label !== "SYNTHETIC") problems.push("data_label must be REAL or SYNTHETIC");
  if (JSON.stringify(model.features) !== JSON.stringify(FEATURES)) problems.push("its features are not the ones this app computes");
  for (const key of ["mean", "scale", "coefficients"] as const) {
    const values = model[key];
    if (!Array.isArray(values) || values.length !== FEATURES.length || !values.every(finite)) problems.push(`${key} must hold ${FEATURES.length} numbers`);
  }
  if (Array.isArray(model.scale) && model.scale.some((s) => !(s > 0))) problems.push("every scale must be above 0");
  if (!finite(model.intercept)) problems.push("intercept must be a number");
  const cuts = model.cut_offs;
  if (cuts === undefined) problems.push("cut_offs is missing (it may be null: ranking only)");
  else if (cuts !== null && !(finite(cuts.moderate) && finite(cuts.elevated) && finite(cuts.high) && cuts.moderate <= cuts.elevated && cuts.elevated <= cuts.high)) {
    problems.push("cut_offs must give moderate, elevated and high in order");
  }
  if (cuts?.tier1_from !== undefined && !["moderate", "elevated", "high"].includes(cuts.tier1_from)) problems.push("tier1_from must be moderate, elevated or high");
  const towns = model.towns ?? {};
  for (const town of loadTowns()) {
    const delay = towns[town.psgc]?.reporting_delay_weeks;
    if (delay !== undefined && !(Number.isInteger(delay) && delay >= 0)) problems.push(`${town.name}: the reporting delay must be a whole number of weeks`);
  }
  if (Object.keys(towns).length === 0) problems.push("it names no town and reporting delay");
  for (const [name, file] of Object.entries(MODEL_INPUTS)) {
    const bytes = fs.readFileSync(file);
    // a checkout may have turned the line ends into CRLF
    const same = [sha256(bytes), sha256(bytes.toString("utf8").replace(/\r\n/g, "\n"))].includes(model.inputs_sha256?.[name]);
    if (!same) problems.push(`it was built on a different ${name} from the one this app has`);
  }
  return problems;
}

export interface ActiveModel {
  versionId: number;
  sha256: string;
  model: ModelFile;
}

export function activeModel(db: Db): ActiveModel | undefined {
  const row = db
    .prepare("SELECT v.id, v.sha256, v.document FROM model_activation a JOIN model_version v ON v.id = a.model_version_id ORDER BY a.id DESC LIMIT 1")
    .get() as { id: number; sha256: string; document: string } | undefined;
  return row && { versionId: row.id, sha256: row.sha256, model: JSON.parse(row.document) as ModelFile };
}

function activate(db: Db, versionId: number): void {
  db.prepare("INSERT INTO model_activation (model_version_id, activated_at) VALUES (?, ?)").run(versionId, new Date().toISOString());
}

export function installModel(db: Db, text: string): ActiveModel {
  let model: ModelFile;
  try {
    model = JSON.parse(text) as ModelFile;
  } catch {
    throw new AppError(400, "The model file is not valid JSON.");
  }
  const problems = modelProblems(model);
  if (problems.length) throw new AppError(400, `The model was not installed: ${problems.join("; ")}.`);
  if (model.data_label === "REAL") refuseSyncedFolders(db, "A REAL model cannot be installed");
  const hash = sha256(text);
  return db.transaction(() => {
    setDatabaseLabel(db, model.data_label);
    db.prepare("INSERT OR IGNORE INTO model_version (sha256, data_label, document, installed_at) VALUES (?, ?, ?, ?)").run(
      hash, model.data_label, text, new Date().toISOString());
    const { id } = db.prepare("SELECT id FROM model_version WHERE sha256 = ?").get(hash) as { id: number };
    if (activeModel(db)?.versionId !== id) activate(db, id);
    return activeModel(db)!;
  })();
}

/** Back to the version that was in use before this one. */
export function rollbackModel(db: Db): ActiveModel {
  const current = activeModel(db);
  const previous = db
    .prepare("SELECT model_version_id AS id FROM model_activation WHERE model_version_id <> ? ORDER BY id DESC LIMIT 1")
    .get(current?.versionId ?? -1) as { id: number } | undefined;
  if (!current || !previous) throw new AppError(409, "There is no earlier model to go back to.");
  activate(db, previous.id);
  return activeModel(db)!;
}

