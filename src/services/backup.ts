// A weekly copy of the database, made with SQLite's own backup while the app runs, into a folder
// the office chooses (another drive). The last few are kept.

import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { Db } from "../db/connection";

export const KEEP_BACKUPS = 8;
export const BACKUP_EVERY_DAYS = 7;
const NAME = /^aedispatch-(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})Z\.db$/;

export interface Backup {
  file: string;
  at: Date;
}

/** Newest first. A folder that is not there holds no backups. */
export function listBackups(dir: string): Backup[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .flatMap((name) => {
      const m = NAME.exec(name);
      return m ? [{ file: path.join(dir, name), at: new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`) }] : [];
    })
    .sort((a, b) => b.at.getTime() - a.at.getTime());
}

export function backupDue(dir: string, now = new Date()): boolean {
  const latest = listBackups(dir)[0];
  return !latest || now.getTime() - latest.at.getTime() >= BACKUP_EVERY_DAYS * 86_400_000;
}

export async function backupDatabase(db: Db, dir: string, now = new Date(), keep = KEEP_BACKUPS): Promise<string> {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `aedispatch-${now.toISOString().slice(0, 19).replace(/:/g, "")}Z.db`);
  const part = `${file}.part`;
  await db.backup(part);
  const copy = new Database(part, { readonly: true });
  try {
    if (copy.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("The backup copy failed its integrity check.");
  } finally {
    copy.close();
  }
  fs.renameSync(part, file);
  for (const old of listBackups(dir).slice(keep)) fs.rmSync(old.file);
  return file;
}
