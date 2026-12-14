// The Tier 2 cluster rule, as in model/replay.py `cluster_rule` (the reference): 3 or more cases in
// one purok in the two latest known weeks; in the whole barangay only where it has never reported
// puroks, and then marked as based on the total. Cases of a week that has only a barangay total are
// never added to a purok: where a barangay that reports puroks could have reached 3 with them, the
// cluster is only possible. The app lists both kinds for the officer and sends no one.

export const CLUSTER_MIN_CASES = 3;
export const CLUSTER_WEEKS = 2;

export const POSSIBLE_CLUSTER_TEXT = "possible cluster: purok not recorded for some cases";
/** Shown with every cluster confirmed on the barangay total, on every screen and in the group-chat message. */
export const BY_TOTAL_CLUSTER_TEXT = "based on the barangay total; purok not recorded";

export interface ClusterStatus {
  /** The largest purok's recorded cases, or the barangay total where no puroks were ever reported. */
  count: number;
  /** The barangay's cases in the window. */
  total: number;
  confirmed: boolean;
  possible: boolean;
  /** Confirmed on the barangay total, because no purok was ever reported. */
  byTotal: boolean;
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
  const reported = [...listed].some((w) => w <= origin - delay); // in the window or before it
  const largest = () => Math.max(...[...puroks!.values()].map((byWeek) => sum(recorded.map((w) => byWeek.get(w) ?? 0))));
  const count = recorded.length ? largest() : reported ? 0 : all;
  const unknown = !reported ? 0 : recorded.length ? sum(weeks.filter((w) => !listed.has(w)).map((w) => total.get(w) ?? 0)) : all;
  const confirmed = count >= CLUSTER_MIN_CASES;
  const possible = !confirmed && unknown > 0 && count + unknown >= CLUSTER_MIN_CASES;
  return { count, total: all, confirmed, possible, byTotal: confirmed && !reported };
}
