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

export const MIGRATIONS: Migration[] = [{ name: "001_staff", sql: STAFF }];
