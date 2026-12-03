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

export const MIGRATIONS: Migration[] = [
  { name: "001_staff", sql: STAFF },
  { name: "002_registry", sql: REGISTRY },
  { name: "003_towns", sql: TOWNS },
];
