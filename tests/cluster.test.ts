import { describe, expect, it } from "vitest";
import { addPurokCases, clusterStatus } from "../src/services/scoring/cluster";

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
  });

  it("calls it possible where the cases without a purok could make up the difference", () => {
    // week 1: 1 recorded plus 2 without a purok; week 3: two weeks of totals only, 3 cases; week 7: 1 + 1 is not enough
    expect(weeks.map((w) => w.possible)).toEqual([false, true, false, true, false, false, false, false]);
    expect(weeks[1].total).toBe(4);
  });

  it("never confirms on the barangay total: with no purok in the file the cases are only a possible cluster", () => {
    expect(clusterStatus(total, undefined, 1, 0)).toEqual({ count: 0, total: 4, confirmed: false, possible: true, byCount: false });
    expect(clusterStatus(total, undefined, 3, 2)).toMatchObject({ confirmed: false, possible: true }); // the latest known week is 1
    // a first purok report in week 6 says nothing about the weeks before it
    const later = new Map([["1", new Map([[6, 1]])]]);
    expect(clusterStatus(total, later, 4, 0)).toMatchObject({ confirmed: false, possible: true });
    expect(clusterStatus(total, later, 8, 0)).toMatchObject({ confirmed: false, possible: false });
  });

  it("confirms with no purok in the file only by counting against the registered number of puroks", () => {
    // 4 cases in two weeks: they cannot fit 1 purok (2 at most), and fit 2 puroks (2 each)
    expect(clusterStatus(total, undefined, 1, 0, 1)).toEqual({ count: 4, total: 4, confirmed: true, possible: false, byCount: true });
    expect(clusterStatus(total, undefined, 1, 0, 2)).toEqual({ count: 0, total: 4, confirmed: false, possible: true, byCount: false });
  });
});

describe("confirming by count", () => {
  /** Reported puroks in week 0; then `before` and `last` cases in weeks 3 and 4, without a purok
   *  (week 3 as 2 cases recorded in one purok when `recordedTwo`). */
  function at(last: number, before: number, registered: number | undefined, named = 1, recordedTwo = false) {
    const cases = new Map([[3, recordedTwo ? 2 : before], [4, last]]);
    const puroks = new Map(Array.from({ length: named }, (_, i) => [String(i), new Map([[0, 0]])]));
    if (recordedTwo) puroks.get("0")!.set(3, 2);
    const s = clusterStatus(cases, puroks, 4, 0, registered);
    return [s.count, s.confirmed, s.possible, s.byCount];
  }

  it("confirms only where the cases cannot fit the puroks at 2 each", () => {
    expect(at(3, 4, 3)).toEqual([7, true, false, true]); // 7 cases, 3 puroks: one has 3 or more
    expect(at(3, 3, 3)).toEqual([0, false, true, false]); // 6 fit
    expect(at(5, 0, 3, 1, true)).toEqual([7, true, false, true]); // 2 recorded, 5 more
    expect(at(4, 0, 3, 1, true)).toEqual([2, false, true, false]);
    expect(at(3, 0, 1)).toEqual([3, true, false, true]);
  });

  it("leaves it possible where the number of puroks is unknown or plainly wrong", () => {
    expect(at(3, 4, undefined)).toEqual([0, false, true, false]);
    expect(at(3, 4, 3, 4)).toEqual([0, false, true, false]); // four names used, three registered
  });
});

describe("purok names", () => {
  it("adds up one purok written in other letter case or with extra spaces, and no other variant", () => {
    const by = new Map<string, Map<number, number>>();
    for (const [name, cases] of [["Purok 1", 1], ["PUROK  1", 1], [" purok 1 ", 1], ["1", 2]] as const) addPurokCases(by, name, 0, cases);
    expect([...by].map(([name, weeks]) => [name, weeks.get(0)])).toEqual([["purok 1", 3], ["1", 2]]);
  });
});
