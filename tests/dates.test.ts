import { describe, it, expect } from "vitest";
import { addDays, dayOfYear, daysBetween, isValidDate, todayUtc } from "../src/util/dates";

describe("dates", () => {
  it("does day arithmetic", () => {
    expect(addDays("2026-11-05", -6)).toBe("2026-10-30");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(daysBetween("2026-11-01", "2026-11-05")).toBe(4);
    expect(daysBetween("2026-11-05", "2026-11-01")).toBe(-4);
    expect(dayOfYear("2026-01-01")).toBe(1);
    expect(dayOfYear("2026-12-31")).toBe(365);
  });

  it("rejects dates that do not exist", () => {
    expect(isValidDate("2026-02-30")).toBe(false);
    expect(isValidDate("2026-2-3")).toBe(false);
    expect(isValidDate("2026-11-05")).toBe(true);
    expect(() => addDays("nonsense", 1)).toThrow();
  });

  it("gives today's date in UTC", () => {
    expect(todayUtc(new Date("2026-11-05T23:30:00.000Z"))).toBe("2026-11-05");
  });
});
