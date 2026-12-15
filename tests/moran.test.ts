import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { benjaminiHochberg, globalMoran, localMoran, untestable } from "../src/algorithms/moran";
import { loadNeighbours } from "../src/registry/adjacency";

// the fixture's largest case draws 9,999 permutations for every barangay
vi.setConfig({ testTimeout: 30_000 });

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "shared", "moran.json"), "utf8"));

/** Daraga's neighbours by position, without the pairs that cross into another town. */
const near: number[][] = (() => {
  const position = new Map<string, number>(fixture.codes.map((c: string, i: number) => [c, i]));
  const all = loadNeighbours();
  return fixture.codes.map((c: string) => (all.get(c) ?? []).flatMap((n) => position.get(n) ?? []).sort((a, b) => a - b));
})();

const close = (got: number, want: number) => expect(Math.abs(got - want)).toBeLessThan(1e-9);

describe("Moran's I, as model/moran.py computes it", () => {
  for (const c of fixture.cases) {
    it(c.title, () => {
      const options = { permutations: c.permutations, seed: fixture.seed };
      const g = globalMoran(c.x, near, options);
      for (const key of ["i", "expected", "permutationMean", "p"] as const) close(g[key], c.global[key]);
      const local = localMoran(c.x, near, options);
      expect(local.map((r) => r.quadrant)).toEqual(c.local.map((r: { quadrant: string }) => r.quadrant));
      local.forEach((r, i) => {
        for (const key of ["localI", "p", "q"] as const) close(r[key], c.local[i][key]);
      });
    });
  }

  it("corrects p-values for the number of tests", () => {
    const { p, q } = fixture.benjamini_hochberg;
    benjaminiHochberg(p).forEach((value, i) => close(value, q[i]));
    // by hand: the two smallest of three tests
    expect(benjaminiHochberg([0.01, 0.9, 0.02])).toEqual([0.03, 0.9, 0.03]);
  });

  it("says when there is nothing to test", () => {
    const ring = [[1, 2], [0, 2], [0, 1]];
    expect(untestable([0, 0, 0], ring)).toBe("no_pattern");
    expect(untestable([1, 0, 0], [[1], [0], []])).toBe("no_neighbours");
    expect(untestable([1, 0, 0], ring)).toBeNull();
    expect(() => globalMoran([2, 2, 2], ring)).toThrow("Moran's I is not defined");
  });
});
