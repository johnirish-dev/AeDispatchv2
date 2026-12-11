import { describe, expect, it } from "vitest";
import { Row, madeUpEntries, report, resortTop, sameTopK } from "../src/eval/heapScale";
import { mulberry32 } from "../src/sim/random";

describe("heap scale test", () => {
  it.each([54, 124, 720])("heap and re-sort give the same top k at %i barangays", (n) => {
    const rng = mulberry32(n);
    const base = madeUpEntries(n, rng);
    // repeated values, so that ties are exercised
    const changes = Array.from({ length: n }, () => ({ id: Math.floor(rng() * n), score: Math.floor(rng() * 10) / 10 }));
    expect(sameTopK(base, 5, changes)).toBe(true);
  });

  it("breaks ties by the smaller id, as the heap does", () => {
    const store = [2, 0, 1].map((id) => ({ id, score: 1 }));
    expect(resortTop(store, 2).map((e) => e.id)).toEqual([0, 1]);
  });

  it("states in the report that a re-sort is already fast at 54 and 124, with the measured figures", () => {
    const timing = (median: number) => ({ median, p95: median * 2 });
    const row = (n: number, resort: number): Row => ({
      n,
      batchSize: 1,
      heapOne: timing(1),
      resortOne: timing(resort),
      heapBatch: timing(1),
      resortBatch: timing(resort),
      heapBuild: timing(1),
      fullSort: timing(resort),
    });
    const text = report([row(54, 7), row(124, 16), row(42010, 9000)], "test machine");
    expect(text).toContain("7.0 microseconds at 54 and 16.0 microseconds at 124");
    expect(text).toContain("95th percentile at most 32.0");
    expect(text).toContain("The scores are made up.");
  });
});
