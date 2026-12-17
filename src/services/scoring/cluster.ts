// The Tier 2 cluster rule, as in model/replay.py `cluster_rule` (the reference): 3 or more recorded cases in
// one purok in the two latest known weeks. Cases with no purok (a week that has only a barangay total, or a
// case file without puroks) are never added to a purok, and never make a cluster confirmed by the barangay
// total. Where they could make up the difference, the cluster is only possible. Counting confirms it where
// the barangay's number of puroks is registered, with or without purok data: if the cases cannot all fit with
// no purok above 2, one purok has reached 3. The app lists both kinds for the officer and sends no one.
// (Runs stored before 2026-12-16 may still carry the old "confirmed on the total" mark; nothing new does.)

import { purokKey } from "../../registry/puroks";

export const CLUSTER_MIN_CASES = 3;
export const CLUSTER_WEEKS = 2;

export const POSSIBLE_CLUSTER_TEXT = "possible cluster: purok not recorded for some cases";
/** Shown with a cluster that an older stored run confirmed on the barangay total; no new run makes one. */
export const BY_TOTAL_CLUSTER_TEXT = "based on the barangay total; purok not recorded";
/** Shown with every cluster confirmed by counting the cases against the number of puroks. */
export const BY_COUNT_CLUSTER_TEXT = "confirmed by count; purok not recorded";

export interface ClusterStatus {
  /** The largest purok's recorded cases; the barangay total where it was confirmed by count. */
  count: number;
  /** The barangay's cases in the window. */
  total: number;
  confirmed: boolean;
  possible: boolean;
  /** Confirmed by counting: the cases cannot fit the registered puroks without one reaching 3 (with or without purok data). */
  byCount: boolean;
}

/** Adds a purok's cases under its name without letter case or extra spaces, as model/replay.py does. */
export function addPurokCases(puroks: Map<string, Map<number, number>>, purok: string, week: number, cases: number): void {
  const key = purokKey(purok);
  const byWeek = puroks.get(key) ?? puroks.set(key, new Map()).get(key)!;
  byWeek.set(week, (byWeek.get(week) ?? 0) + cases);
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
  /** The barangay's registered number of puroks; undefined where it is not known. */
  purokCount?: number,
): ClusterStatus {
  const weeks = Array.from({ length: CLUSTER_WEEKS }, (_, i) => origin - delay - i);
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const all = sum(weeks.map((w) => total.get(w) ?? 0));
  const listed = new Set([...(puroks?.values() ?? [])].flatMap((byWeek) => [...byWeek.keys()]));
  const recorded = weeks.filter((w) => listed.has(w));
  const largest = () => Math.max(...[...puroks!.values()].map((byWeek) => sum(recorded.map((w) => byWeek.get(w) ?? 0))));
  const count = recorded.length ? largest() : 0;
  // cases whose purok is not recorded: all of them where no week of the window has puroks
  const unknown = recorded.length ? sum(weeks.filter((w) => !listed.has(w)).map((w) => total.get(w) ?? 0)) : all;
  const reachedInOne = count >= CLUSTER_MIN_CASES;
  const couldReach = !reachedInOne && unknown > 0 && count + unknown >= CLUSTER_MIN_CASES;
  // A registered number smaller than the purok names already used is wrong, and is not used.
  const named = [...(puroks?.values() ?? [])].filter((byWeek) => [...byWeek.keys()].some((w) => w <= origin - delay)).length;
  const byCount = couldReach && !!purokCount && named <= purokCount && all > (CLUSTER_MIN_CASES - 1) * purokCount;
  return {
    count: byCount ? all : count, total: all,
    confirmed: reachedInOne || byCount,
    possible: couldReach && !byCount,
    byCount,
  };
}
