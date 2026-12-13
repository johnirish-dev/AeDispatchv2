// Officer accounts. One or more officers per town; made by `npm run officer`, never from a settings file.

import type { Db } from "../db/connection";
import { createStaff, findStaffByUsername, updateStaff } from "../db/repositories/userRepo";
import { hashPassword } from "../db/security";
import { AppError, isUniqueViolation } from "../errors";
import { nameKey } from "../registry/names";
import { Town, loadTowns } from "../registry/towns";

export const MIN_PASSWORD_LENGTH = 8;

/** A town by its PSGC code or any of its names. An unknown town is an error, never a guess. */
export function findTown(text: string, towns: Town[] = loadTowns()): Town {
  const key = nameKey(text);
  const found = towns.find((t) => t.psgc === text.trim() || (key !== "" && [t.name, ...t.otherNames].some((n) => nameKey(n) === key)));
  if (!found) throw new AppError(400, `"${text}" is not a town in towns.csv (${towns.map((t) => t.name).join(", ")}).`);
  return found;
}

function checkedHash(password: string): string {
  if (password.length < MIN_PASSWORD_LENGTH) throw new AppError(400, `A password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
  return hashPassword(password);
}

function existing(db: Db, username: string) {
  const staff = findStaffByUsername(db, username);
  if (!staff) throw new AppError(404, `There is no account "${username}".`);
  return staff;
}

export function addOfficer(db: Db, input: { username: string; displayName?: string; town: string; password: string }): number {
  const username = input.username.trim();
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw new AppError(400, "A username is 3 to 40 letters, digits, dots, dashes or underscores.");
  const town = findTown(input.town);
  const passwordHash = checkedHash(input.password);
  try {
    return createStaff(db, { username, displayName: input.displayName?.trim() || "Health Officer", passwordHash, townPsgc: town.psgc });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, `The account "${username}" already exists.`);
    throw err;
  }
}

/** A new password also switches a disabled account back on. */
export function resetPassword(db: Db, username: string, password: string): void {
  updateStaff(db, existing(db, username).id, { passwordHash: checkedHash(password), active: true });
}

export function setOfficerTown(db: Db, username: string, town: string): Town {
  const found = findTown(town);
  updateStaff(db, existing(db, username).id, { townPsgc: found.psgc });
  return found;
}

export function disableOfficer(db: Db, username: string): void {
  updateStaff(db, existing(db, username).id, { active: false });
}
