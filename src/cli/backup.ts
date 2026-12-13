// npm run backup        one backup of the database now, into BACKUP_DIR

import { backupDatabase } from "../services/backup";
import { database, run } from "./common";

run(async () => {
  const dir = process.env.BACKUP_DIR;
  if (!dir) throw new Error("Set BACKUP_DIR in .env to a folder on another drive.");
  console.log(`Wrote ${await backupDatabase(database(), dir)}`);
});
