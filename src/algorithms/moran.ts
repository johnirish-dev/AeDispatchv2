// Moran's I: do neighbouring barangays have similar values more than chance would give?
// The same statistics as model/moran.py, the reference, with the same draws (mulberry32), so both give
// identical results (tests/fixtures/shared/moran.json).
//
//   z = x - mean(x);  W = each barangay's neighbours, row-standardised
//   global I = (z' W z) / (z' z)
//   local  I_i = z_i * (mean of its neighbours' z) / (z' z / n)
// p-values are pseudo p-values from random permutations, doubled for a two-sided test.

import { mulberry32, type Rng } from "../sim/random";

export const PERMUTATION_SEED = 20261202;
/** The smallest possible p is 2 / (this + 1); with 999 it would be too large to pass the correction below. */
export const MAP_PERMUTATIONS = 9999;
export const ALPHA = 0.05;
const TIE = 1e-12;

export type Quadrant = "High-High" | "Low-Low" | "High-Low" | "Low-High";

export interface MoranOptions {
  permutations?: number;
  seed?: number;
}

export interface GlobalMoran {
  n: number;
  i: number;
  /** The value with no spatial pattern. */
  expected: number;
  permutationMean: number;
  p: number;
}

export interface LocalMoran {
  localI: number;
  p: number;
  /** p corrected for testing every barangay at once (Benjamini-Hochberg). */
  q: number;
  quadrant: Quadrant;
}

const total = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

/** Why Moran's I is not defined for these values, or null when it is. */
export function untestable(x: readonly number[], near: readonly number[][]): "no_neighbours" | "no_pattern" | null {
  if (near.some((n) => n.length === 0)) return "no_neighbours";
  const mean = total(x) / x.length;
  return x.every((v) => Math.abs(v - mean) <= 1e-8) ? "no_pattern" : null;
}

/** `x` has one finite value per barangay; `near[i]` lists barangay i's neighbours by position, ascending. */
function deviations(x: readonly number[], near: readonly number[][]): number[] {
  if (x.length !== near.length || !x.every(Number.isFinite)) throw new Error("x must have one finite value per barangay");
  const why = untestable(x, near);
  if (why) throw new Error(why === "no_pattern" ? "every value is the same, so Moran's I is not defined" : "a barangay has no neighbours");
  const mean = total(x) / x.length;
  return x.map((v) => v - mean);
}

const lagOf = (z: readonly number[], near: readonly number[][]) => near.map((n) => n.reduce((a, j) => a + z[j], 0) / n.length);
const cross = (z: readonly number[], near: readonly number[][]) => lagOf(z, near).reduce((a, lag, i) => a + z[i] * lag, 0);

/** One-sided in the direction of the observed deviation, doubled and capped at 1. */
function pseudoP(observed: number, centre: number, simulated: readonly number[]): number {
  const extreme = observed >= centre
    ? simulated.filter((s) => s >= observed - TIE).length
    : simulated.filter((s) => s <= observed + TIE).length;
  return Math.min(1, (2 * (extreme + 1)) / (simulated.length + 1));
}

/** The adjusted p-value (q) of each test, in the order given. */
export function benjaminiHochberg(p: readonly number[]): number[] {
  const order = p.map((_, i) => i).sort((a, b) => p[a] - p[b]);
  const q = new Array<number>(p.length).fill(1);
  let smallest = 1;
  for (let rank = p.length; rank >= 1; rank--) {
    const i = order[rank - 1];
    smallest = Math.min(smallest, (p[i] * p.length) / rank);
    q[i] = smallest;
  }
  return q;
}

export function globalMoran(x: readonly number[], near: readonly number[][], options: MoranOptions = {}): GlobalMoran {
  const { permutations = MAP_PERMUTATIONS, seed = PERMUTATION_SEED } = options;
  const z = deviations(x, near);
  const n = z.length;
  const rand: Rng = mulberry32(seed);
  const denominator = z.reduce((a, v) => a + v * v, 0);
  const observed = cross(z, near) / denominator;
  const simulated: number[] = [];
  for (let k = 0; k < permutations; k++) {
    const shuffled = z.slice();
    for (let j = n - 1; j > 0; j--) {
      const r = Math.floor(rand() * (j + 1));
      [shuffled[j], shuffled[r]] = [shuffled[r], shuffled[j]];
    }
    simulated.push(cross(shuffled, near) / denominator);
  }
  const mean = total(simulated) / permutations;
  return { n, i: observed, expected: -1 / (n - 1), permutationMean: mean, p: pseudoP(observed, mean, simulated) };
}

/** One entry per barangay, in the order of `x`. Each keeps its own value while the others are drawn around it. */
export function localMoran(x: readonly number[], near: readonly number[][], options: MoranOptions = {}): LocalMoran[] {
  const { permutations = MAP_PERMUTATIONS, seed = PERMUTATION_SEED } = options;
  const z = deviations(x, near);
  const n = z.length;
  const rand: Rng = mulberry32(seed);
  const m2 = z.reduce((a, v) => a + v * v, 0) / n;
  const lag = lagOf(z, near);
  const rows = z.map((own, i) => {
    const localI = (own * lag[i]) / m2;
    const others = z.filter((_, j) => j !== i);
    const k = near[i].length;
    const simulated: number[] = [];
    for (let draw = 0; draw < permutations; draw++) {
      const pool = others.slice();
      let sum = 0;
      for (let j = 0; j < k; j++) {
        const r = j + Math.floor(rand() * (n - 1 - j));
        [pool[j], pool[r]] = [pool[r], pool[j]];
        sum += pool[j];
      }
      simulated.push((own * (sum / k)) / m2);
    }
    const quadrant: Quadrant = own > 0 ? (lag[i] > 0 ? "High-High" : "High-Low") : lag[i] > 0 ? "Low-High" : "Low-Low";
    return { localI, p: pseudoP(localI, total(simulated) / permutations, simulated), quadrant };
  });
  const q = benjaminiHochberg(rows.map((r) => r.p));
  return rows.map((r, i) => ({ ...r, q: q[i] }));
}
