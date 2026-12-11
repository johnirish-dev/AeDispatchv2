// How fast is the Max Heap compared with sorting the whole list again, and how does that change as
// the number of barangays grows?   npm run perf:heap   (writes reports/heap_performance.md)
//
// Adapted from the first version's performance test. The scores are made up; only the timings are
// measurements, and they differ a little between runs and machines. Both methods answer the same
// question after scores change: "which are the k highest-ranked barangays now?"
//   heap:    update the changed scores in the MaxHeap (updateKey), then read the top k.
//   re-sort: change the scores in a list kept in barangay order, copy it, sort the copy, take k.
// The re-sort starts from the unsorted list on purpose: sorting a list already almost in order is
// much faster, which would flatter it.

import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HeapEntry, MaxHeap } from "../algorithms/maxHeap";
import { mulberry32 } from "../sim/random";

export const SETTINGS = {
  // Daraga; Daraga and Legazpi; about all of Albay; a middle step; about all of the Philippines
  sizes: [54, 124, 720, 5000, 42010],
  k: 5, // the largest number of weekly places the evaluation reports
  reps: 300,
  warmup: 50,
  seed: 20261210,
};

/** Microseconds. */
export interface Timing {
  median: number;
  p95: number;
}

export interface Row {
  n: number;
  batchSize: number;
  heapOne: Timing;
  resortOne: Timing;
  heapBatch: Timing;
  resortBatch: Timing;
  heapBuild: Timing;
  fullSort: Timing;
}

export interface Change {
  id: number;
  score: number;
}

/** Higher score first, equal scores to the smaller id: the heap's own rule. */
const byRank = (a: HeapEntry, b: HeapEntry): number =>
  a.score !== b.score ? b.score - a.score : (a.id as number) - (b.id as number);

export function resortTop(store: HeapEntry[], k: number): HeapEntry[] {
  return store.slice().sort(byRank).slice(0, k);
}

export function madeUpEntries(n: number, rng: () => number): HeapEntry[] {
  return Array.from({ length: n }, (_, id) => ({ id, score: rng() }));
}

/** True when both methods give the same top k after the same changes. */
export function sameTopK(base: HeapEntry[], k: number, changes: Change[]): boolean {
  const heap = new MaxHeap();
  heap.build(base);
  const store = base.map((e) => ({ ...e }));
  for (const c of changes) {
    heap.updateKey(c.id, c.score);
    store[c.id].score = c.score;
  }
  const fromHeap = heap.topK(k);
  const fromSort = resortTop(store, k);
  return (
    heap.isValid() &&
    fromHeap.length === fromSort.length &&
    fromHeap.every((e, i) => e.id === fromSort[i].id && e.score === fromSort[i].score)
  );
}

let sink = 0; // read by the report, so the timed work cannot be optimised away
const consume = (x: number): void => {
  sink = (sink + x) % 1_000_003;
};

// The engine optimises code only after it has run for a while, so the warm-up runs at least
// SETTINGS.warmup times and for at least this long.
const WARMUP_MIN_MS = 60;
const WARMUP_MAX_REPS = 20_000;

function measure(run: (i: number) => void): Timing {
  const total = SETTINGS.reps + SETTINGS.warmup;
  const warmStart = process.hrtime.bigint();
  for (let i = 0; i < WARMUP_MAX_REPS; i++) {
    if (i >= SETTINGS.warmup && Number(process.hrtime.bigint() - warmStart) / 1e6 >= WARMUP_MIN_MS) break;
    run(i % total);
  }
  const samples = new Float64Array(SETTINGS.reps);
  for (let i = 0; i < SETTINGS.reps; i++) {
    const start = process.hrtime.bigint();
    run(i);
    samples[i] = Number(process.hrtime.bigint() - start) / 1000;
  }
  samples.sort();
  const at = (p: number) => samples[Math.max(0, Math.ceil(p * samples.length) - 1)];
  return { median: at(0.5), p95: at(0.95) };
}

function measureSize(n: number): Row {
  const rng = mulberry32(SETTINGS.seed + n);
  const k = Math.min(SETTINGS.k, n);
  const batchSize = Math.max(1, Math.ceil(n * 0.01));
  const total = SETTINGS.reps + SETTINGS.warmup;
  const base = madeUpEntries(n, rng);
  // chosen before the clock starts, so drawing random numbers is not timed
  const changes: Change[] = Array.from({ length: total * batchSize }, () => ({ id: Math.floor(rng() * n), score: rng() }));
  if (!sameTopK(base, k, changes.slice(0, batchSize))) {
    throw new Error(`The heap and the re-sort disagree at n = ${n}: the comparison would be meaningless.`);
  }

  const withHeap = (size: number): Timing => {
    const heap = new MaxHeap();
    heap.build(base);
    return measure((i) => {
      for (let j = 0; j < size; j++) heap.updateKey(changes[i * size + j].id, changes[i * size + j].score);
      consume(heap.topK(k)[0].id as number);
    });
  };
  const withSort = (size: number): Timing => {
    const store = base.map((e) => ({ ...e }));
    return measure((i) => {
      for (let j = 0; j < size; j++) store[changes[i * size + j].id].score = changes[i * size + j].score;
      consume(resortTop(store, k)[0].id as number);
    });
  };

  return {
    n,
    batchSize,
    heapOne: withHeap(1),
    resortOne: withSort(1),
    heapBatch: withHeap(batchSize),
    resortBatch: withSort(batchSize),
    heapBuild: measure(() => {
      const heap = new MaxHeap();
      heap.build(base);
      consume(heap.size);
    }),
    fullSort: measure(() => consume(base.slice().sort(byRank)[0].id as number)),
  };
}

const us = (t: Timing): string => `${t.median.toFixed(1)} (${t.p95.toFixed(1)})`;
const times = (slow: Timing, fast: Timing): string => (fast.median > 0 ? (slow.median / fast.median).toFixed(1) : "n/a");

export function report(rows: Row[], machine: string): string {
  const small = rows.filter((r) => r.n <= 124);
  const slowestSmall = Math.max(...small.map((r) => r.resortOne.p95));
  const table = (head: string[], body: string[][]): string[] => [
    `| ${head.join(" | ")} |`,
    `|${"---|".repeat(head.length)}`,
    ...body.map((r) => `| ${r.join(" | ")} |`),
    "",
  ];
  return [
    "# Heap scale test",
    "",
    "**The scores are made up.** The timings are measured on the machine below and differ a little between runs and machines.",
    "",
    `- Machine: ${machine}`,
    `- Top k = ${SETTINGS.k}; ${SETTINGS.reps} timed repetitions after a warm-up; seed ${SETTINGS.seed}.`,
    "- Microseconds, median (95th percentile). Before timing, both methods are checked to give the same top k.",
    "",
    "## Reading the result",
    "",
    `**At 54 and 124 barangays a full re-sort is already fast** (after one changed score, ${small
      .map((r) => `${r.resortOne.median.toFixed(1)} microseconds at ${r.n}`)
      .join(" and ")}; 95th percentile at most ${slowestSmall.toFixed(1)}), far below anything a person would notice, so the heap ` +
      "matters mainly at larger scales.",
    "",
    "## One score changes, then the top k",
    "",
    ...table(
      ["barangays", "heap", "re-sort", "re-sort / heap"],
      rows.map((r) => [String(r.n), us(r.heapOne), us(r.resortOne), times(r.resortOne, r.heapOne)]),
    ),
    "## 1 percent of scores change, then the top k",
    "",
    ...table(
      ["barangays", "scores changed", "heap", "re-sort", "re-sort / heap"],
      rows.map((r) => [String(r.n), String(r.batchSize), us(r.heapBatch), us(r.resortBatch), times(r.resortBatch, r.heapBatch)]),
    ),
    "## Ranking everything from scratch",
    "",
    ...table(
      ["barangays", "heap build", "full sort", "sort / build"],
      rows.map((r) => [String(r.n), us(r.heapBuild), us(r.fullSort), times(r.fullSort, r.heapBuild)]),
    ),
    "Not measured here: the time to compute a barangay's score with the model.",
    "",
  ].join("\n");
}

function main(): void {
  const rows = SETTINGS.sizes.map((n) => {
    console.log(`measuring ${n} barangays`);
    return measureSize(n);
  });
  const cpus = os.cpus();
  const machine =
    `${cpus[0]?.model.trim() ?? "unknown CPU"}, ${cpus.length} logical cores, ` +
    `${(os.totalmem() / 2 ** 30).toFixed(1)} GB memory, Node ${process.version}, ${process.platform}`;
  const out = path.resolve(__dirname, "../../reports/heap_performance.md");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, report(rows, machine), "utf8");
  console.log(`Wrote reports/heap_performance.md (check value ${sink})`);
}

if (require.main === module) main();
