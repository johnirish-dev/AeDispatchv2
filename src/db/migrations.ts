// Schema migrations. They live in TypeScript (not .sql files) so that `tsc`
// builds carry them along with no copy step. To change the schema, add a new
// entry at the end; never edit one that has already been applied.

export interface Migration {
  name: string;
  sql: string;
}

// ISO timestamp default, e.g. 2026-11-05T09:00:00.000Z
const NOW = "TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))";

const STAFF = `
CREATE TABLE staff_user (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'officer' CHECK (role IN ('officer')),
  password_hash TEXT NOT NULL,
  created_at ${NOW},
  updated_at ${NOW}
);
`;

// The barangay registry, keyed by the 10-digit PSGC code kept as text (a number would lose the leading zero).
// Filled from data/registry/barangays.csv at start-up.
const REGISTRY = `
CREATE TABLE barangay (
  psgc TEXT PRIMARY KEY CHECK (length(psgc) = 10 AND psgc NOT GLOB '*[^0-9]*'),
  name TEXT NOT NULL,
  lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
  area_km2 REAL NOT NULL CHECK (area_km2 > 0),
  area_source TEXT NOT NULL,
  population INTEGER NOT NULL CHECK (population > 0),
  population_year INTEGER NOT NULL,
  population_source TEXT NOT NULL,
  created_at ${NOW},
  updated_at ${NOW}
);
`;

// More than one town: each barangay records its town. Filled by the registry sync at start-up.
const TOWNS = `
ALTER TABLE barangay ADD COLUMN town_psgc TEXT NOT NULL DEFAULT '';
ALTER TABLE barangay ADD COLUMN town TEXT NOT NULL DEFAULT '';
`;

// Each officer belongs to one town and can be switched off.
const OFFICER_TOWN = `
ALTER TABLE staff_user ADD COLUMN town_psgc TEXT NOT NULL DEFAULT '';
ALTER TABLE staff_user ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1));
`;

// Case files. Rows are never changed: a later file's rows for a barangay-week replace the earlier
// ones in the current_* views, and the earlier ones stay on record.
const CASES = `
CREATE TABLE database_label (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data_label TEXT NOT NULL CHECK (data_label IN ('REAL', 'SYNTHETIC')),
  set_at TEXT NOT NULL
);
CREATE TABLE town_setting (
  town_psgc TEXT PRIMARY KEY,
  missing_rows TEXT NOT NULL CHECK (missing_rows IN ('zero', 'error')),
  set_at TEXT NOT NULL
);
CREATE TABLE case_import (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  town_psgc TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  first_week TEXT NOT NULL,
  last_week TEXT NOT NULL,
  rows_in_file INTEGER NOT NULL,
  total_cases INTEGER NOT NULL,
  filled_zeros INTEGER NOT NULL,
  replaced INTEGER NOT NULL,
  zeroed INTEGER NOT NULL,
  imported_by INTEGER NOT NULL REFERENCES staff_user(id),
  imported_at TEXT NOT NULL
);
CREATE TABLE case_week (
  import_id INTEGER NOT NULL REFERENCES case_import(id),
  psgc TEXT NOT NULL REFERENCES barangay(psgc),
  week TEXT NOT NULL,
  cases INTEGER NOT NULL CHECK (cases >= 0),
  PRIMARY KEY (psgc, week, import_id)
);
CREATE TABLE purok_week (
  import_id INTEGER NOT NULL REFERENCES case_import(id),
  psgc TEXT NOT NULL REFERENCES barangay(psgc),
  week TEXT NOT NULL,
  purok TEXT NOT NULL,
  cases INTEGER NOT NULL CHECK (cases >= 0),
  PRIMARY KEY (psgc, week, import_id, purok)
);
CREATE VIEW current_case_week AS
  SELECT c.* FROM case_week c
  WHERE c.import_id = (SELECT MAX(import_id) FROM case_week x WHERE x.psgc = c.psgc AND x.week = c.week);
CREATE VIEW current_purok_week AS
  SELECT p.* FROM purok_week p
  JOIN current_case_week c ON c.psgc = p.psgc AND c.week = p.week AND c.import_id = p.import_id;
`;

// Installed model files and the scores computed from them. A past run is never changed.
const MODELS = `
CREATE TABLE model_version (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sha256 TEXT NOT NULL UNIQUE,
  data_label TEXT NOT NULL CHECK (data_label IN ('REAL', 'SYNTHETIC')),
  document TEXT NOT NULL,
  installed_at TEXT NOT NULL
);
CREATE TABLE model_activation (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_version_id INTEGER NOT NULL REFERENCES model_version(id),
  activated_at TEXT NOT NULL
);
CREATE TABLE score_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  town_psgc TEXT NOT NULL,
  decision_week TEXT NOT NULL,
  model_version_id INTEGER NOT NULL REFERENCES model_version(id),
  last_case_week TEXT NOT NULL,
  last_weather_week TEXT NOT NULL,
  last_import_id INTEGER NOT NULL REFERENCES case_import(id),
  created_at TEXT NOT NULL
);
CREATE TABLE score (
  run_id INTEGER NOT NULL REFERENCES score_run(id),
  psgc TEXT NOT NULL REFERENCES barangay(psgc),
  probability REAL NOT NULL CHECK (probability BETWEEN 0 AND 1),
  level INTEGER CHECK (level BETWEEN 0 AND 3),
  tier1 INTEGER NOT NULL CHECK (tier1 IN (0, 1)),
  cluster INTEGER NOT NULL CHECK (cluster IN (0, 1)),
  new_this_week INTEGER NOT NULL CHECK (new_this_week IN (0, 1)),
  features TEXT NOT NULL,
  PRIMARY KEY (run_id, psgc)
);
`;

// What the officer decided. A recommendation is one barangay and tier over consecutive qualifying
// weeks, so it keeps its first decision. The follow-up status keeps its history.
const DECISIONS = `
CREATE TABLE recommendation (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  psgc TEXT NOT NULL REFERENCES barangay(psgc),
  tier INTEGER NOT NULL CHECK (tier IN (1, 2)),
  first_week TEXT NOT NULL,
  last_week TEXT NOT NULL,
  score_run_id INTEGER NOT NULL REFERENCES score_run(id),
  why TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('confirmed', 'rejected')),
  rejection_reason TEXT NOT NULL DEFAULT '',
  officer_id INTEGER NOT NULL REFERENCES staff_user(id),
  decided_at TEXT NOT NULL,
  UNIQUE (psgc, tier, first_week),
  CHECK (decision <> 'rejected' OR length(trim(rejection_reason)) > 0)
);
CREATE TABLE follow_up (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recommendation_id INTEGER NOT NULL REFERENCES recommendation(id),
  status TEXT NOT NULL CHECK (status IN ('not_started', 'in_progress', 'done')),
  officer_id INTEGER NOT NULL REFERENCES staff_user(id),
  at TEXT NOT NULL
);
`;

// Weather days fetched after the committed files. Insert only: the first value seen is the one kept.
const WEATHER = `
CREATE TABLE weather_fetch (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  series TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  request_url TEXT NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  error TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  response TEXT NOT NULL DEFAULT ''
);
CREATE TABLE weather_day (
  series TEXT NOT NULL,
  date TEXT NOT NULL,
  precip_mm REAL NOT NULL CHECK (precip_mm >= 0),
  tmean_c REAL NOT NULL,
  tmin_c REAL NOT NULL,
  tmax_c REAL NOT NULL,
  fetch_id INTEGER NOT NULL REFERENCES weather_fetch(id),
  PRIMARY KEY (series, date)
);
-- also against INSERT OR REPLACE, which removes the old row without the delete trigger
CREATE TRIGGER weather_day_no_replace BEFORE INSERT ON weather_day
  WHEN EXISTS (SELECT 1 FROM weather_day WHERE series = NEW.series AND date = NEW.date)
  BEGIN SELECT RAISE(ABORT, 'weather days are never replaced'); END;
CREATE TRIGGER weather_day_no_update BEFORE UPDATE ON weather_day BEGIN SELECT RAISE(ABORT, 'weather days are never changed'); END;
CREATE TRIGGER weather_day_no_delete BEFORE DELETE ON weather_day BEGIN SELECT RAISE(ABORT, 'weather days are never removed'); END;
`;

// Every case import a run used (another town's counts feed the neighbour feature), and the
// barangays a run could not score, which may still have an open cluster.
const RUN_INPUTS = `
CREATE TABLE score_run_import (
  run_id INTEGER NOT NULL REFERENCES score_run(id),
  import_id INTEGER NOT NULL REFERENCES case_import(id),
  PRIMARY KEY (run_id, import_id)
);
CREATE TABLE score_missing (
  run_id INTEGER NOT NULL REFERENCES score_run(id),
  psgc TEXT NOT NULL REFERENCES barangay(psgc),
  reason TEXT NOT NULL,
  cluster INTEGER NOT NULL CHECK (cluster IN (0, 1)),
  new_this_week INTEGER NOT NULL CHECK (new_this_week IN (0, 1)),
  PRIMARY KEY (run_id, psgc)
);
`;

// A cluster that cannot be confirmed because some cases have no purok: the barangay's total, kept
// beside the confirmed flag. Empty for no possible cluster.
const POSSIBLE_CLUSTER = `
ALTER TABLE score ADD COLUMN possible_total INTEGER;
ALTER TABLE score_missing ADD COLUMN possible_total INTEGER;
`;

// A cluster confirmed on the barangay total, to be labelled wherever it is shown.
const CLUSTER_BASIS = `
ALTER TABLE score ADD COLUMN by_total INTEGER NOT NULL DEFAULT 0 CHECK (by_total IN (0, 1));
ALTER TABLE score_missing ADD COLUMN by_total INTEGER NOT NULL DEFAULT 0 CHECK (by_total IN (0, 1));
`;

// Clusters confirmed by counting cases against the number of puroks, and each barangay's cases in the
// window (null in runs stored before this), which orders clusters that have no score.
const CLUSTER_COUNT = `
ALTER TABLE score ADD COLUMN by_count INTEGER NOT NULL DEFAULT 0 CHECK (by_count IN (0, 1));
ALTER TABLE score_missing ADD COLUMN by_count INTEGER NOT NULL DEFAULT 0 CHECK (by_count IN (0, 1));
ALTER TABLE score ADD COLUMN window_total INTEGER CHECK (window_total >= 0);
ALTER TABLE score_missing ADD COLUMN window_total INTEGER CHECK (window_total >= 0);
`;

// The officer's actions, replacing the unused tables of 007: a decision can be made without scores,
// a rejection can be changed with both kept, and a cluster also records the team visit. Rows are only
// added; the latest one is in force. An item is one barangay over consecutive listed weeks.
const ACTIONS = `
CREATE TABLE action_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  psgc TEXT NOT NULL REFERENCES barangay(psgc),
  week TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('model', 'possible', 'confirmed')),
  snapshot TEXT NOT NULL,
  run_id INTEGER REFERENCES score_run(id),
  created_at TEXT NOT NULL
);
CREATE TABLE action_decision (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES action_item(id),
  decision TEXT NOT NULL CHECK (decision IN ('confirmed', 'rejected')),
  reason TEXT NOT NULL DEFAULT '',
  officer_id INTEGER NOT NULL REFERENCES staff_user(id),
  at TEXT NOT NULL,
  CHECK (decision <> 'rejected' OR length(trim(reason)) > 0)
);
CREATE TABLE team_visit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES action_item(id),
  visit INTEGER NOT NULL CHECK (visit IN (0, 1)),
  reason TEXT NOT NULL DEFAULT '',
  officer_id INTEGER NOT NULL REFERENCES staff_user(id),
  at TEXT NOT NULL
);
CREATE TABLE action_status (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES action_item(id),
  status TEXT NOT NULL CHECK (status IN ('not_started', 'in_progress', 'done')),
  officer_id INTEGER NOT NULL REFERENCES staff_user(id),
  at TEXT NOT NULL
);
`;

export const MIGRATIONS: Migration[] = [
  { name: "001_staff", sql: STAFF },
  { name: "002_registry", sql: REGISTRY },
  { name: "003_towns", sql: TOWNS },
  { name: "004_officer_town", sql: OFFICER_TOWN },
  { name: "005_cases", sql: CASES },
  { name: "006_models", sql: MODELS },
  { name: "007_decisions", sql: DECISIONS },
  { name: "008_weather", sql: WEATHER },
  { name: "009_run_inputs", sql: RUN_INPUTS },
  { name: "010_possible_cluster", sql: POSSIBLE_CLUSTER },
  { name: "011_cluster_basis", sql: CLUSTER_BASIS },
  { name: "012_cluster_count", sql: CLUSTER_COUNT },
  { name: "013_actions", sql: ACTIONS },
];
