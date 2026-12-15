import "dotenv/config";
import { SessionManager } from "./api/auth";
import { listenSettings } from "./api/hosting";
import { createApp } from "./app";
import { openDatabase } from "./db/connection";
import { runMigrations } from "./db/migrate";
import { countStaff } from "./db/repositories/userRepo";
import { loadBarangays, syncBarangays } from "./registry/barangays";
import { WeekCalendar } from "./registry/weekCalendar";
import { backupDatabase, backupDue } from "./services/backup";
import { refresh } from "./services/refresh";

const port = Number(process.env.PORT) || 3000;

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

// Checked first, so a setting that is refused stops the app before anything else happens.
let listen: ReturnType<typeof listenSettings>;
try {
  listen = listenSettings(process.env);
} catch (err) {
  fail((err as Error).message);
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

if (countStaff(db) === 0) console.log("No officer account yet. Add one with: npm run officer -- add --username NAME --town TOWN");

// A weekly backup to BACKUP_DIR, looked at on start and every few hours. A missing drive is reported and tried again.
const backupDir = process.env.BACKUP_DIR;
async function backUpIfDue(): Promise<void> {
  if (!backupDir || !backupDue(backupDir)) return;
  try {
    console.log(`Backup written: ${await backupDatabase(db, backupDir)}`);
  } catch (err) {
    console.error(`Backup failed, will try again: ${(err as Error).message}`);
  }
}
if (!backupDir) console.log("No backups are made: BACKUP_DIR is not set in .env.");
void backUpIfDue();
setInterval(() => void backUpIfDue(), 6 * 3_600_000);

// Weather (only with WEATHER_FETCH=on) and scores, on start and every few hours.
const refreshNow = () => refresh(db, (l) => console.log(l)).catch((err) => console.error(`Refresh failed: ${(err as Error).message}`));
void refreshNow();
setInterval(() => void refreshNow(), 6 * 3_600_000);

const app = createApp({
  db,
  // With no SESSION_SECRET a random one is made, which is fine because sessions live in memory.
  sessions: new SessionManager(process.env.SESSION_SECRET || undefined, undefined, listen.https),
});

// This computer only, unless HOST says otherwise and HTTPS is in front (see hosting.ts).
app.listen(port, listen.host, () => {
  console.log(`AeDispatch running on http://localhost:${port}`);
});
