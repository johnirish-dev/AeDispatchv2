import "dotenv/config";
import { SessionManager } from "./api/auth";
import { createApp } from "./app";
import { openDatabase } from "./db/connection";
import { runMigrations } from "./db/migrate";
import { countStaff, createStaff } from "./db/repositories/userRepo";
import { hashPassword } from "./db/security";
import { loadBarangays, syncBarangays } from "./registry/barangays";
import { WeekCalendar } from "./registry/weekCalendar";

const port = Number(process.env.PORT) || 3000;

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const db = openDatabase();
runMigrations(db); // creates the tables if the file is new; changes nothing otherwise

// The barangay registry and the week calendar are read from data/registry/ and checked at every start.
try {
  const { added, updated } = syncBarangays(db, loadBarangays());
  if (added + updated > 0) console.log(`Barangay registry: ${added} added, ${updated} updated.`);
  WeekCalendar.load();
} catch (err) {
  fail(`Could not load the registry: ${(err as Error).message}`);
}

// The first start creates the officer account from .env. No password is kept in the code.
if (countStaff(db) === 0) {
  const username = (process.env.OFFICER_USERNAME ?? "").trim();
  const password = process.env.OFFICER_PASSWORD ?? "";
  if (username === "" || password.length < 8) {
    fail("No officer account yet. Set OFFICER_USERNAME and OFFICER_PASSWORD (at least 8 characters) in .env, then start again.");
  }
  createStaff(db, { username, displayName: (process.env.OFFICER_DISPLAY_NAME ?? "").trim() || "Health Officer", passwordHash: hashPassword(password) });
  console.log(`Created the officer account "${username}".`);
}

const app = createApp({
  db,
  // With no SESSION_SECRET a random one is made, which is fine because sessions live in memory.
  sessions: new SessionManager(process.env.SESSION_SECRET || undefined),
});

app.listen(port, "127.0.0.1", () => {
  console.log(`AeDispatch running on http://localhost:${port}`);
});
