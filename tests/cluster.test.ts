import { describe, expect, it } from "vitest";
import { clusterStatus } from "../src/services/scoring/cluster";

// The same eight weeks as model/tests/test_replay.py: weeks 0, 4 and 6 have puroks, the others a total only.
const total = new Map([2, 2, 0, 3, 3, 1, 1, 1].map((n, week) => [week, n]));
const puroks = new Map([
  ["1", new Map([[0, 1], [4, 3]])],
  ["2", new Map([[0, 1], [6, 1]])],
]);
const weeks = [...total.keys()].map((week) => clusterStatus(total, puroks, week, 0));

describe("the cluster rule", () => {
  it("counts only recorded purok cases for a barangay that has reported puroks", () => {
    expect(weeks.map((w) => w.count)).toEqual([1, 1, 0, 0, 3, 3, 1, 1]);
    expect(weeks.map((w) => w.confirmed)).toEqual([false, false, false, false, true, true, false, false]);
    expect(weeks.some((w) => w.byTotal)).toBe(false);
  });

  it("calls it possible where the cases without a purok could make up the difference", () => {
    // week 1: 1 recorded plus 2 without a purok; week 3: two weeks of totals only, 3 cases; week 7: 1 + 1 is not enough
    expect(weeks.map((w) => w.possible)).toEqual([false, true, false, true, false, false, false, false]);
    expect(weeks[1].total).toBe(4);
  });

  it("uses the barangay total, and says so, only where no purok was ever reported", () => {
    expect(clusterStatus(total, undefined, 1, 0)).toEqual({ count: 4, total: 4, confirmed: true, possible: false, byTotal: true });
    expect(clusterStatus(total, undefined, 3, 2)).toMatchObject({ count: 4, byTotal: true }); // the latest known week is 1
    // a first purok report in week 6 says nothing about the weeks before it
    const later = new Map([["1", new Map([[6, 1]])]]);
    expect(clusterStatus(total, later, 4, 0)).toMatchObject({ confirmed: true, byTotal: true });
    expect(clusterStatus(total, later, 8, 0)).toMatchObject({ confirmed: false, byTotal: false });
  });
});
