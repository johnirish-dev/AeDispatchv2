import type { Db } from "../connection";

export interface StaffUser {
  id: number;
  username: string;
  displayName: string;
  role: string;
  passwordHash: string;
}

const now = () => new Date().toISOString();

export function createStaff(
  db: Db,
  u: { username: string; displayName: string; passwordHash: string },
  at: string = now(),
): number {
  const info = db
    .prepare(
      `INSERT INTO staff_user (username, display_name, role, password_hash, created_at, updated_at)
       VALUES (?, ?, 'officer', ?, ?, ?)`,
    )
    .run(u.username, u.displayName, u.passwordHash, at, at);
  return Number(info.lastInsertRowid);
}

export function findStaffByUsername(db: Db, username: string): StaffUser | undefined {
  const r = db.prepare("SELECT * FROM staff_user WHERE username = ?").get(username) as
    | { id: number; username: string; display_name: string; role: string; password_hash: string }
    | undefined;
  return r
    ? { id: r.id, username: r.username, displayName: r.display_name, role: r.role, passwordHash: r.password_hash }
    : undefined;
}

export function countStaff(db: Db): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM staff_user").get() as { n: number }).n;
}
