// The Tier 2 cluster rule, as in model/replay.py `cluster_rule` (the reference): 3 or more cases in
// one purok in the two latest known weeks, in the whole barangay where those weeks have no puroks.
// Cases of a week that has only a barangay total are never added to a purok: where they could make up
// the difference, the cluster is only possible. Only a confirmed cluster sends the team out.

export const CLUSTER_MIN_CASES = 3;
export const CLUSTER_WEEKS = 2;

export const POSSIBLE_CLUSTER_TEXT = "possible cluster: purok not recorded for some cases";

export interface ClusterStatus {
  /** The largest purok's recorded cases, or the barangay total where no week has puroks. */
  count: number;
  /** The barangay's cases in the window. */
  total: number;
  confirmed: boolean;
  possible: boolean;
}

/**
 * For one barangay at the end of week `origin`.
 * `total` is its cases by week position; `puroks` is purok -> (week position -> cases).
 */
export function clusterStatus(
  total: Map<number, number>,
  puroks: Map<string, Map<number, number>> | undefined,
  origin: number,
  delay: number,
): ClusterStatus {
  const weeks = Array.from({ length: CLUSTER_WEEKS }, (_, i) => origin - delay - i);
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const all = sum(weeks.map((w) => total.get(w) ?? 0));
  const listed = new Set([...(puroks?.values() ?? [])].flatMap((byWeek) => [...byWeek.keys()]));
  const recorded = weeks.filter((w) => listed.has(w));
  const count = recorded.length ? Math.max(...[...puroks!.values()].map((byWeek) => sum(recorded.map((w) => byWeek.get(w) ?? 0)))) : all;
  const unknown = recorded.length ? sum(weeks.filter((w) => !listed.has(w)).map((w) => total.get(w) ?? 0)) : 0;
  const confirmed = count >= CLUSTER_MIN_CASES;
  return { count, total: all, confirmed, possible: !confirmed && unknown > 0 && count + unknown >= CLUSTER_MIN_CASES };
}
