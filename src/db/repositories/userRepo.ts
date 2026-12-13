import type { Db } from "../connection";

export interface StaffUser {
  id: number;
  username: string;
  displayName: string;
  role: string;
  passwordHash: string;
  /** The town this officer sees; empty for an account made before towns were recorded (it cannot sign in). */
  townPsgc: string;
  active: boolean;
}

const now = () => new Date().toISOString();

export function createStaff(
  db: Db,
  u: { username: string; displayName: string; passwordHash: string; townPsgc?: string },
  at: string = now(),
): number {
  const info = db
    .prepare(
      `INSERT INTO staff_user (username, display_name, role, password_hash, town_psgc, created_at, updated_at)
       VALUES (?, ?, 'officer', ?, ?, ?, ?)`,
    )
    .run(u.username, u.displayName, u.passwordHash, u.townPsgc ?? "", at, at);
  return Number(info.lastInsertRowid);
}

export function findStaffByUsername(db: Db, username: string): StaffUser | undefined {
  const r = db.prepare("SELECT * FROM staff_user WHERE username = ?").get(username) as
    | { id: number; username: string; display_name: string; role: string; password_hash: string; town_psgc: string; active: number }
    | undefined;
  return r
    ? { id: r.id, username: r.username, displayName: r.display_name, role: r.role, passwordHash: r.password_hash, townPsgc: r.town_psgc, active: r.active === 1 }
    : undefined;
}

export function updateStaff(db: Db, id: number, change: { passwordHash?: string; townPsgc?: string; active?: boolean }, at: string = now()): void {
  db.prepare(
    `UPDATE staff_user SET password_hash = COALESCE(?, password_hash), town_psgc = COALESCE(?, town_psgc),
     active = COALESCE(?, active), updated_at = ? WHERE id = ?`,
  ).run(change.passwordHash ?? null, change.townPsgc ?? null, change.active === undefined ? null : Number(change.active), at, id);
}

export function countStaff(db: Db): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM staff_user").get() as { n: number }).n;
}
