import { Db, openDatabase } from "../src/db/connection";
import { runMigrations } from "../src/db/migrate";

export function emptyDb(): Db {
  const db = openDatabase(":memory:");
  runMigrations(db);
  return db;
}

export function count(db: Db, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}
