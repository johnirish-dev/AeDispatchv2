import { describe, it, expect, vi } from "vitest";
import { openDatabase } from "../src/db/connection";
import { runMigrations } from "../src/db/migrate";
import { MIGRATIONS } from "../src/db/migrations";
import { countStaff, createStaff, findStaffByUsername } from "../src/db/repositories/userRepo";
import { hashPassword, hashToken, verifyPassword } from "../src/db/security";
import { emptyDb } from "./helpers";

// the upgrade test opens a database once for every earlier version
vi.setConfig({ testTimeout: 30_000 });

describe("schema", () => {
  it("runs migrations once and only once", () => {
    const db = emptyDb();
    expect(runMigrations(db)).toEqual([]);
    const names = (db.prepare("SELECT name FROM schema_migrations ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(MIGRATIONS.map((m) => m.name));
  });

  it("upgrades a database made by any earlier version, keeping what it holds", () => {
    // an old database has run only the first `done` migrations; opening it with this version runs the rest
    for (let done = 1; done < MIGRATIONS.length; done++) {
      const db = openDatabase(":memory:");
      runMigrations(db, MIGRATIONS.slice(0, done));
      // written the way the first version wrote it (the later columns do not exist yet)
      db.prepare("INSERT INTO staff_user (username, display_name, role, password_hash) VALUES ('officer', 'O', 'officer', ?)").run(hashPassword("pw"));
      const applied = runMigrations(db);
      expect(applied, `from ${done} migrations`).toEqual(MIGRATIONS.slice(done).map((m) => m.name));
      expect(findStaffByUsername(db, "officer"), `from ${done} migrations`).toBeTruthy();
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(runMigrations(db)).toEqual([]); // and a second start changes nothing
      db.close();
    }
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
