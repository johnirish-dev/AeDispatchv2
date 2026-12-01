import { describe, it, expect } from "vitest";
import { runMigrations } from "../src/db/migrate";
import { MIGRATIONS } from "../src/db/migrations";
import { countStaff, createStaff, findStaffByUsername } from "../src/db/repositories/userRepo";
import { hashPassword, hashToken, verifyPassword } from "../src/db/security";
import { emptyDb } from "./helpers";

describe("schema", () => {
  it("runs migrations once and only once", () => {
    const db = emptyDb();
    expect(runMigrations(db)).toEqual([]);
    const names = (db.prepare("SELECT name FROM schema_migrations ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(MIGRATIONS.map((m) => m.name));
  });

  it("refuses a duplicate username and an unknown role", () => {
    const db = emptyDb();
    createStaff(db, { username: "officer", displayName: "O", passwordHash: hashPassword("pw") });
    expect(() => createStaff(db, { username: "officer", displayName: "P", passwordHash: hashPassword("pw") })).toThrow(/UNIQUE/);
    expect(() =>
      db.prepare("INSERT INTO staff_user (username, display_name, role, password_hash) VALUES ('x', 'X', 'admin', 'h')").run(),
    ).toThrow(/CHECK/);
  });
});

describe("users and security", () => {
  it("hashes and verifies passwords", () => {
    const stored = hashPassword("demo1234");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("demo1234", stored)).toBe(true);
    expect(verifyPassword("wrong", stored)).toBe(false);
    expect(verifyPassword("demo1234", "garbage")).toBe(false);
    expect(hashPassword("demo1234")).not.toBe(stored); // random salt
    expect(hashPassword("demo1234", "00".repeat(16))).toBe(hashPassword("demo1234", "00".repeat(16)));
  });

  it("finds staff by username and counts them", () => {
    const db = emptyDb();
    expect(countStaff(db)).toBe(0);
    createStaff(db, { username: "officer", displayName: "O", passwordHash: hashPassword("pw") });
    expect(findStaffByUsername(db, "officer")!.displayName).toBe("O");
    expect(findStaffByUsername(db, "nobody")).toBeUndefined();
    expect(countStaff(db)).toBe(1);
  });

  it("hashes tokens the same way every time", () => {
    expect(hashToken("secret")).toBe(hashToken("secret"));
    expect(hashToken("secret")).not.toBe(hashToken("other"));
    expect(hashToken("secret")).toMatch(/^[0-9a-f]{64}$/);
  });
});
