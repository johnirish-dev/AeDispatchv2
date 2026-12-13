// The Tier 2 cluster rule, as in model/replay.py: 3 or more cases in one purok in the two latest
// known weeks, in the whole barangay where there are no puroks. A week that has only a barangay
// total counts as that total in each purok.

export const CLUSTER_MIN_CASES = 3;
export const CLUSTER_WEEKS = 2;

/**
 * The count the rule looks at, for one barangay at the end of week `origin`.
 * `total` is its cases by week position; `puroks` is purok -> (week position -> cases).
 */
export function clusterCount(
  total: Map<number, number>,
  puroks: Map<string, Map<number, number>> | undefined,
  origin: number,
  delay: number,
): number {
  const end = origin - delay;
  const weeks = Array.from({ length: CLUSTER_WEEKS }, (_, i) => end - i);
  const sum = (valueOf: (week: number) => number) => weeks.reduce((s, w) => s + valueOf(w), 0);
  if (!puroks?.size) return sum((w) => total.get(w) ?? 0);
  const listed = new Set([...puroks.values()].flatMap((byWeek) => [...byWeek.keys()]));
  return Math.max(...[...puroks.values()].map((byWeek) => sum((w) => (listed.has(w) ? (byWeek.get(w) ?? 0) : (total.get(w) ?? 0)))));
}
