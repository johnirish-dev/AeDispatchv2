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
  it("counts recorded puroks, or totals where there are none, and never gives a purok the rest", () => {
    expect(weeks.map((w) => w.count)).toEqual([1, 1, 2, 3, 3, 3, 1, 1]);
    expect(weeks.map((w) => w.confirmed)).toEqual([false, false, false, true, true, true, false, false]);
  });

  it("calls it possible only where the cases without a purok could make up the difference", () => {
    expect(weeks.map((w) => w.possible)).toEqual([false, true, false, false, false, false, false, false]);
    expect(weeks[1].total).toBe(4);
  });

  it("uses the barangay total where a barangay has no puroks at all", () => {
    expect(clusterStatus(total, undefined, 1, 0)).toEqual({ count: 4, total: 4, confirmed: true, possible: false });
    expect(clusterStatus(total, undefined, 3, 2)).toMatchObject({ count: 4 }); // the latest known week is 1
  });
});
