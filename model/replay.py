"""Replays the test weeks under the two tiers of dispatch.

    .venv\\Scripts\\python -m model.replay                      (the SYNTHETIC case file)
    .venv\\Scripts\\python -m model.replay --cases data/private/file.csv --label REAL

TIER 1. Any barangay that qualifies is recommended for its own health workers: no weekly limit.
Here: model probability at or above a cut-off, or an open Tier 2 cluster, confirmed or possible. Each baseline is given
the same number of recommendations in the same town and week.

TIER 2. In this replay the health office team visits confirmed clusters only: 3 or more cases in one purok in
the two latest known weeks (the whole barangay where it has never reported puroks). Cases of a week with
only a barangay total are never added to a purok; they can make a cluster possible, not confirmed, unless the
barangay's purok count is registered and they cannot all fit at 2 a purok ("confirmed by count"). The replay lets
the team make at most so many visits a week, and the model only orders the waiting clusters. That limit is for this
evaluation only: the app assigns and caps no visits, lists confirmed and possible clusters by priority, and the
officer decides. One visit a working day is the Daraga health office's figure (PROVISIONAL; assumed for Legazpi).

SECONDARY. Fixed numbers of visits a week for every barangay, as if the team made routine rounds.

This is an indicator only: a recommendation or visit is assumed not to change later cases, so
nothing here shows cases prevented. Uses saved predictions. Writes <LABEL>_replay.md and .csv.
"""

from __future__ import annotations

import argparse
import sys
from dataclasses import replace

import numpy as np
import pandas as pd

from model import paths
from model import ranking_metrics as rm
from model.evaluate import _cell, _markdown, collect, town_ks
from model.export import output_dirs
from model.fairness import GROUPS, size_groups
from model.puroks import load_purok_counts, purok_key
from model.registry import load_registry
from model.run_model import case_files, prepare, synthetic_case_file
from model.splits import SplitSettings

# fixed before the replay was run
CUT_OFFS = (0.02, 0.05, 0.10, 0.20)  # Tier 1 probability cut-offs; Stage 8 picks the real one
TIER2_MIN_CASES = 3
TIER2_WEEKS = 2  # the 14 days, as the two latest known weeks
CEILINGS = (5, 3, 1)  # team visits a week
ORDERS = {"model order": "model", "case-count order": "count"}
FLAG_WEEKS = 4  # how far before a cluster a model flag is looked for
RULE = "model cut-off or open cluster"
BASELINES = {"last week's cases": "last_week", "case-count-only model": "case_only", "SE1 formula": "se1_formula",
             "UPRI detector": "upri", "random": None}
# the secondary comparison
SKIPS = (4, 0, 8)  # weeks a visited barangay is left out of a queue; the first is the main one
RECENT_WEEKS = 4  # a positive week counts as covered if visited in it or in this many weeks before
RANDOM_DRAWS = 300  # a random choice with a skip rule depends on earlier weeks, so it is drawn
SEQUENTIAL = "full pass (worst case)"
MODEL = "model priority"
LAST_WEEK = "last week's cases"
RANDOM = "random"
RESERVED = "model priority, one slot reserved (exploratory)"
SCHEDULES = [SEQUENTIAL, MODEL, LAST_WEEK, RANDOM, RESERVED]
PAIRS = [(MODEL, SEQUENTIAL), (MODEL, RANDOM), (MODEL, LAST_WEEK), (RESERVED, SEQUENTIAL), (RESERVED, MODEL)]
NEVER = -10**9


def sequential(n: int, weeks: int, k: int) -> np.ndarray:
    """Barangays in a fixed order (their position here is PSGC order), k a week, round and round.
    One run for every starting point: (starts, weeks, barangays), True where visited."""
    visited = np.zeros((n, weeks, n), dtype=bool)
    for start in range(n):
        for t in range(weeks):
            visited[start, t, (start + t * k + np.arange(k)) % n] = True
    return visited


def queue(score: np.ndarray, keys: np.ndarray, k: int, skip: int, reserve: bool = False) -> np.ndarray:
    """Each week the k highest scores among the barangays not visited in the last `skip` weeks, ties
    by the draw's random key. With `reserve`, the last of the k places goes instead to the eligible
    barangay visited longest ago (never visited counts as longest; then the higher score).
    `score` is (weeks, barangays), `keys` (draws, weeks, barangays)."""
    draws, weeks, n = keys.shape
    visited = np.zeros((draws, weeks, n), dtype=bool)
    last = np.full((draws, n), NEVER)
    row = np.arange(draws)[:, None]
    for t in range(weeks):
        eligible = t - last > skip
        if (eligible.sum(axis=1) < k).any():
            raise ValueError(f"fewer than {k} barangays are eligible with a skip of {skip} weeks")
        worth = np.broadcast_to(-score[t], (draws, n))
        order = np.lexsort((keys[:, t], worth, ~eligible))
        picks = order[:, : k - 1 if reserve else k]
        visited[row, t, picks] = True
        if reserve:
            free = eligible & ~visited[:, t]
            oldest = np.lexsort((keys[:, t], worth, last, ~free))[:, :1]
            visited[row, t, oldest] = True
        last[visited[:, t]] = t
    return visited


def gaps(visited: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Per draw and barangay: the longest wait in weeks from one visit to the next (the start and the
    end of the replay count as visits), and whether it was never visited."""
    draws, weeks, n = visited.shape
    last = np.full((draws, n), -1)
    longest = np.zeros((draws, n), dtype=int)
    for t in range(weeks):
        longest = np.where(visited[:, t], np.maximum(longest, t - last), longest)
        last = np.where(visited[:, t], t, last)
    return np.maximum(longest, weeks - last), ~visited.any(axis=1)


def onset_hits(visited: np.ndarray, onsets: list[tuple[int, int, list[int]]], window: int) -> tuple[np.ndarray, np.ndarray]:
    """`onsets` as (barangay position, onset week position, window week positions). Per onset, averaged
    over the draws: visited in the `window` weeks before, and visited only in the onset week."""
    before, at = np.zeros(len(onsets)), np.zeros(len(onsets))
    for i, (code, onset, weeks) in enumerate(onsets):
        early = [w for w in weeks if onset - window <= w < onset]
        hit = visited[:, early, code].any(axis=1)
        before[i] = hit.mean()
        at[i] = (~hit & visited[:, onset, code]).mean()
    return before, at


def covered(visited: np.ndarray, rows: list[tuple[int, int]], recent: int = RECENT_WEEKS) -> np.ndarray:
    """For (barangay position, week position) pairs: the share of draws with a visit that week or in
    the `recent` weeks before it."""
    return np.array([visited[:, max(0, t - recent) : t + 1, code].any(axis=1).mean() for code, t in rows])


def town_inputs(mine: pd.DataFrame, labels: pd.DataFrame, rows_name: str) -> dict:
    """One town's complete (week, barangay) grid, its onsets and its positive weeks."""
    mine = mine.sort_values(["origin", "psgc"], kind="stable")
    codes = sorted(mine["psgc"].unique())
    weeks = sorted(mine["origin"].astype(int).unique())
    if len(mine) != len(codes) * len(weeks) or weeks != list(range(weeks[0], weeks[-1] + 1)):
        raise RuntimeError("the replay needs every barangay in every week of an unbroken run of weeks")
    shape = (len(weeks), len(codes))
    position = {c: i for i, c in enumerate(codes)}
    these = labels[labels["psgc"].isin(codes)]
    judged = mine
    if rows_name != "all rows":
        these, judged = these[these["label_rule"] == rows_name], mine[mine["label_rule"] == rows_name]
    onsets, _ = rm.find_onsets(these, set(zip(judged["psgc"], judged["origin"].astype(int))), rm.CENSOR_WEEKS)
    positive = judged[judged["y"] == 1]
    return {
        "codes": codes, "weeks": weeks,
        "model": mine["model"].to_numpy(dtype=float).reshape(shape),
        "last_week": mine["last_week"].to_numpy(dtype=float).reshape(shape),
        "onsets": [(position[c], o - weeks[0], [w - weeks[0] for w in window]) for c, o, window in onsets],
        "positive": [(position[c], int(o) - weeks[0]) for c, o in zip(positive["psgc"], positive["origin"])],
        "judged": (np.ones(len(mine), dtype=bool) if rows_name == "all rows" else (mine["label_rule"] == rows_name).to_numpy()).reshape(shape),
    }


def town_schedules(data: dict, k: int, draws: int = RANDOM_DRAWS) -> dict[tuple[int, str], np.ndarray]:
    """(skip, schedule) -> visited. The sequential pass does not use the skip rule: it comes round
    again only after about barangays / k weeks."""
    weeks, n = data["model"].shape
    ties = rm.tie_keys(weeks * n, rm.TIE_DRAWS).reshape(-1, weeks, n)
    chance = rm.tie_keys(weeks * n, draws, rm.SEED + 2).reshape(draws, weeks, n)
    fixed = sequential(n, weeks, k)
    out = {}
    for skip in SKIPS:
        out[(skip, SEQUENTIAL)] = fixed
        out[(skip, MODEL)] = queue(data["model"], ties, k, skip)
        out[(skip, LAST_WEEK)] = queue(data["last_week"], ties, k, skip)
        out[(skip, RANDOM)] = queue(np.zeros((weeks, n)), chance, k, skip)
        out[(skip, RESERVED)] = queue(data["model"], ties, k, skip, reserve=True)
    return out


def measure(visited: np.ndarray, data: dict, group: np.ndarray, week_values: np.ndarray) -> dict:
    """What one schedule did in one town. Per-week sums (`week`) can be pooled over towns and resampled."""
    place = np.searchsorted(week_values, np.array(data["weeks"]))
    size = len(week_values)

    def per_week(values, at) -> np.ndarray:
        return np.bincount(place[np.array(at, dtype=int)], weights=np.asarray(values, dtype=float), minlength=size)

    week: dict[tuple[str, str], tuple[np.ndarray, np.ndarray]] = {}  # (group, measure) -> (hits, number)
    onset_week = [o for _, o, _ in data["onsets"]]
    onset_group = np.array([group[c] for c, _, _ in data["onsets"]], dtype=int)
    row_week = [t for _, t in data["positive"]]
    row_group = np.array([group[c] for c, _ in data["positive"]], dtype=int)
    series = {}
    for window in (rm.LOOKBACK_WEEKS, *rm.LOOKBACK_ALSO):
        before, at = onset_hits(visited, data["onsets"], window)
        series[f"onsets_visited_before_w{window}"] = (before, onset_week, onset_group)
        series[f"onsets_visited_only_in_onset_week_w{window}"] = (at, onset_week, onset_group)
    series["positive_weeks_covered"] = (covered(visited, data["positive"]) if data["positive"] else np.zeros(0), row_week, row_group)
    for name, (values, at, in_group) in series.items():
        for i, label in enumerate(["all", *GROUPS]):
            mine = np.ones(len(values), dtype=bool) if label == "all" else in_group == i - 1
            week[(label, name)] = (per_week(np.asarray(values)[mine], np.array(at, dtype=int)[mine]),
                                   per_week(np.ones(int(mine.sum())), np.array(at, dtype=int)[mine]))
    longest, never = gaps(visited)
    visits = visited.sum(axis=1).mean(axis=0)  # per barangay, averaged over the draws
    return {"week": week, "longest": longest, "never": never, "visits": visits, "group": group, "weeks": len(data["weeks"])}


def pool(parts: list[dict], counts: np.ndarray) -> tuple[dict, dict]:
    """(group, measure) -> (value, sample per resample) over the towns together, and the coverage
    figures: (group, measure) -> value."""
    shares = {}
    for key in parts[0]["week"]:
        hits = sum(p["week"][key][0] for p in parts)
        number = sum(p["week"][key][1] for p in parts)
        with np.errstate(invalid="ignore", divide="ignore"):
            shares[key] = (float(hits.sum() / number.sum()) if number.sum() else float("nan"), (counts @ hits) / (counts @ number), float(number.sum()))
    coverage = {}
    total = sum(p["visits"].sum() for p in parts)
    for i, label in enumerate(["all", *GROUPS]):
        masks = [np.ones(len(p["group"]), dtype=bool) if label == "all" else p["group"] == i - 1 for p in parts]
        visits = sum(p["visits"][m].sum() for p, m in zip(parts, masks))
        barangay_weeks = sum(int(m.sum()) * p["weeks"] for p, m in zip(parts, masks))
        worst = [p["longest"][:, m].max(axis=1).mean() for p, m in zip(parts, masks)]
        coverage[(label, "share_of_visits")] = float(visits / total)
        coverage[(label, "visits_per_barangay_per_year")] = float(visits / barangay_weeks * 52)
        coverage[(label, "longest_wait_weeks")] = float(max(worst))
        coverage[(label, "median_longest_wait_weeks")] = float(np.median(np.concatenate(
            [p["longest"][:, m].mean(axis=0) for p, m in zip(parts, masks)])))
        coverage[(label, "barangays_never_visited")] = float(sum(p["never"][:, m].sum(axis=1).mean() for p, m in zip(parts, masks)))
        coverage[(label, "barangays")] = float(sum(m.sum() for m in masks))
    return shares, coverage



# ---- the data both tiers need ---------------------------------------------------------------------------

def case_panel(data, calendar, codes: list[str], delay: int, purok_counts: dict[str, int] | None = None) -> dict:
    """Arrays over (calendar week, barangay): the cases, and what the cluster rule knows at the end of
    that week (`cluster_rule`)."""
    size, column = len(calendar.weeks), {c: i for i, c in enumerate(codes)}
    cases = np.zeros((size, len(codes)))
    for row in data.barangay_weeks.itertuples(index=False):
        if row.psgc in column:
            cases[calendar.index(row.week_label), column[row.psgc]] = row.cases
    puroks: dict[int, dict[str, np.ndarray]] = {}
    recorded: dict[int, np.ndarray] = {}  # the weeks in which a barangay's cases have puroks
    first: dict[tuple[int, str], int] = {}  # the week each purok name first appears
    for row in data.purok_weeks.itertuples(index=False):
        if row.psgc in column:
            name = purok_key(row.purok)
            series = puroks.setdefault(column[row.psgc], {}).setdefault(name, np.zeros(size))
            series[calendar.index(row.week_label)] += row.cases
            week = calendar.index(row.week_label)
            recorded.setdefault(column[row.psgc], np.zeros(size, dtype=bool))[week] = True
            key = (column[row.psgc], name)
            first[key] = min(week, first.get(key, week))
    names: dict[int, np.ndarray] = {}  # how many purok names each barangay has used up to each week
    for (barangay, _), week in first.items():
        names.setdefault(barangay, np.zeros(size))[week:] += 1
    known_counts = load_purok_counts() if purok_counts is None else purok_counts
    registered = {column[c]: n for c, n in known_counts.items() if c in column}
    count, active, possible, total, by_total, by_count = cluster_rule(cases, puroks, delay, recorded, registered, names)
    return {"codes": codes, "cases": cases, "count": count, "active": active, "possible": possible, "total": total,
            "by_total": by_total, "by_count": by_count}


def cluster_rule(cases: np.ndarray, puroks: dict[int, dict[str, np.ndarray]], delay: int,
                 recorded: dict[int, np.ndarray] | None = None, registered: dict[int, int] | None = None,
                 names: dict[int, np.ndarray] | None = None) -> tuple[np.ndarray, ...]:
    """(count, confirmed, possible, barangay total, confirmed on the total, confirmed by count) at the end of week t, over the
    `TIER2_WEEKS` weeks ending at t - delay.

    A barangay that has never reported puroks by then is counted by its barangay total, and a cluster
    confirmed that way is marked as based on the total. One that has reported them is counted by the
    largest purok's recorded cases: cases of a week that has only a barangay total are never added to a
    purok, and where they could make up the difference the cluster is only possible. Confirmed from
    `TIER2_MIN_CASES`. `recorded` says which weeks have puroks (all of them when not given).

    Counting confirms a possible cluster where the number of puroks is registered: if the cases cannot
    all fit with no purok above `TIER2_MIN_CASES - 1`, counting those already recorded, one purok has
    reached the count. A count smaller than the purok names used (`names`) is wrong and is not used."""
    def window(series: np.ndarray) -> np.ndarray:
        total = np.concatenate([np.zeros((TIER2_WEEKS, *series.shape[1:])), np.cumsum(series, axis=0)])
        return total[TIER2_WEEKS:] - total[:-TIER2_WEEKS]

    total = window(cases)
    count = total.copy()
    unknown = np.zeros_like(total)  # cases whose purok is not recorded, of a barangay that reports puroks
    never = np.ones(total.shape, dtype=bool)  # no puroks reported up to that week
    fits = np.zeros(total.shape, dtype=bool)  # the window's cases cannot fit the registered puroks
    for barangay, by_purok in puroks.items():
        number = (registered or {}).get(barangay)
        if number:
            used = names[barangay] if names else np.full(len(cases), len(by_purok))
            fits[:, barangay] = (used <= number) & (total[:, barangay] > (TIER2_MIN_CASES - 1) * number)
        has = recorded[barangay] if recorded else np.ones(len(cases), dtype=bool)
        some = window(has.astype(float)) > 0
        largest = np.max([window(series) for series in by_purok.values()], axis=0)
        before = np.cumsum(has) > 0  # reported in this week or an earlier one
        never[:, barangay] = ~before
        count[:, barangay] = np.where(some, largest, np.where(before, 0, total[:, barangay]))
        unknown[:, barangay] = np.where(some, window(np.where(has, 0, cases[:, barangay])), np.where(before, total[:, barangay], 0))

    def known(values: np.ndarray) -> np.ndarray:
        out = np.zeros_like(values)
        out[delay:] = values[: len(values) - delay]
        return out

    count, unknown = known(count), known(unknown)
    active = count >= TIER2_MIN_CASES
    possible = ~active & (unknown > 0) & (count + unknown >= TIER2_MIN_CASES)
    by_count = possible & known(fits).astype(bool)
    by_total = active & known(never).astype(bool)
    count = np.where(by_count, known(total), count)  # no purok is known to hold them: the barangay total
    return count, active | by_count, possible & ~by_count, known(total), by_total, by_count


def episodes(active: np.ndarray, before: np.ndarray) -> list[tuple[int, int, int, bool]]:
    """(barangay, first week, last week, already open before the first) of every unbroken run of the
    rule; positions are in the replayed weeks, `before` is the rule in the week before them."""
    out = []
    for b in range(active.shape[1]):
        t = 0
        while t < len(active):
            if not active[t, b]:
                t += 1
                continue
            end = t
            while end + 1 < len(active) and active[end + 1, b]:
                end += 1
            out.append((b, t, end, bool(t == 0 and before[b])))
            t = end + 1
    return out


def two_tier_inputs(mine: pd.DataFrame, panel: dict) -> dict:
    """One town's scores on its (week, barangay) grid, with the cluster rule and the later cases."""
    mine = mine.sort_values(["origin", "psgc"], kind="stable")
    codes, weeks = sorted(mine["psgc"].unique()), sorted(mine["origin"].astype(int).unique())
    shape = (len(weeks), len(codes))
    column = [panel["codes"].index(c) for c in codes]
    at = np.array(weeks)
    return {
        "codes": codes, "weeks": weeks,
        **{name: mine[name].to_numpy(dtype=float).reshape(shape) for name in ("model", "last_week", "case_only", "se1_formula", "upri")},
        "active": panel["active"][at][:, column], "active_before": panel["active"][at[0] - 1][column],
        "possible": panel["possible"][at][:, column],
        "count": panel["count"][at][:, column],
        "later": panel["cases"][at + 1][:, column] + panel["cases"][at + 2][:, column],
    }


# ---- Tier 1 ---------------------------------------------------------------------------------------------

def same_number(score: np.ndarray, keys: np.ndarray, number: np.ndarray) -> np.ndarray:
    """In each week the `number[week]` highest scores, ties by the draw's key: (draws, weeks, barangays)."""
    order = np.lexsort((keys, np.broadcast_to(-score, keys.shape)))
    return np.argsort(order, axis=-1) < number[None, :, None]


def tier1_measure(data: dict, judged: dict, rule: np.ndarray, visited: np.ndarray | None, group: np.ndarray,
                  week_values: np.ndarray) -> dict:
    """What one way of recommending did in one town, as per-week sums that can be pooled and resampled.
    `visited` None means any `rule.sum()` barangays each week, worked out exactly."""
    weeks, n = rule.shape
    number = rule.sum(axis=1).astype(float)
    place = np.searchsorted(week_values, np.array(data["weeks"]))
    nothing = (data["later"] == 0) & judged["judged"]
    onsets = judged["onsets"]
    groups = [np.ones(n, dtype=bool), *[group == i for i in range(len(GROUPS))]]
    if visited is None:
        chance = {(code, t): number[t] / n for t in range(weeks) for code in range(n)}
        repeated = np.concatenate([[0.0], number[1:] * number[:-1] / n])
        empty = number * nothing.sum(axis=1) / n
        counted = number * judged["judged"].sum(axis=1) / n
        by_group = [number * g.sum() / n for g in groups]
    else:
        repeated = np.concatenate([[0.0], (visited[:, 1:] & visited[:, :-1]).sum(axis=2).mean(axis=0)])
        empty = (visited & nothing).sum(axis=2).mean(axis=0)
        counted = (visited & judged["judged"]).sum(axis=2).mean(axis=0)
        by_group = [(visited & g).sum(axis=2).mean(axis=0) for g in groups]

    def per_week(values, at) -> np.ndarray:
        return np.bincount(place[np.array(at, dtype=int)], weights=np.asarray(values, dtype=float), minlength=len(week_values))

    everyone = np.arange(weeks)
    share = {("all", "no_cases_in_next_2_weeks"): (per_week(empty, everyone), per_week(counted, everyone))}
    onset_week = np.array([o for _, o, _ in onsets], dtype=int)
    onset_group = np.array([group[c] for c, _, _ in onsets], dtype=int)
    for window in (rm.LOOKBACK_WEEKS, *rm.LOOKBACK_ALSO):
        trimmed = [(c, o, [w for w in span if w >= o - window]) for c, o, span in onsets]
        if visited is None:
            before, at = (x[0] for x in rm.random_onset_results(chance, trimmed)[:2])
        else:
            before, at = onset_hits(visited, trimmed, window)
        for name, values in (("before", before), ("only_in_onset_week", at)):
            for i, label in enumerate(["all", *GROUPS]):
                mine = np.ones(len(onsets), dtype=bool) if label == "all" else onset_group == i - 1
                share[(label, f"onsets_{name}_w{window}")] = (
                    per_week(values[mine], onset_week[mine]), per_week(np.ones(int(mine.sum())), onset_week[mine]))
    return {"share": share, "recommended": per_week(number, everyone), "repeated": per_week(repeated, everyone),
            "by_group": [float(x.sum()) for x in by_group]}


def tier1_pool(parts: list[dict], counts: np.ndarray, replayed: np.ndarray) -> tuple[dict, dict]:
    """Over towns: (group, measure) -> (value, resamples, number), and the workload figures.
    `replayed` marks the weeks in which any of these towns was replayed."""
    shares = {}
    for key in parts[0]["share"]:
        hits, number = (sum(p["share"][key][i] for p in parts) for i in (0, 1))
        with np.errstate(invalid="ignore", divide="ignore"):
            shares[key] = (float(hits.sum() / number.sum()) if number.sum() else float("nan"), (counts @ hits) / (counts @ number), float(number.sum()))
    weekly = sum(p["recommended"] for p in parts)[replayed]
    repeated = sum(p["repeated"] for p in parts)[replayed]
    load = {("all", "recommended_per_week"): float(weekly.mean()), ("all", "most_in_a_week"): float(weekly.max()),
            ("all", "new_per_week"): float((weekly - repeated).mean()), ("all", "repeated_per_week"): float(repeated.mean())}
    total = sum(p["by_group"][0] for p in parts)
    for i, label in enumerate(GROUPS, start=1):
        load[(label, "share_of_recommendations")] = float(sum(p["by_group"][i] for p in parts) / total) if total else float("nan")
    return shares, load


# ---- Tier 2 ---------------------------------------------------------------------------------------------

def team_queue(active: np.ndarray, spans: list, score: np.ndarray, ties: np.ndarray, ceiling: int) -> dict:
    """Each week the team visits up to `ceiling` waiting clusters, highest score first, ties by key.
    A cluster waits while the rule holds and is visited once. One visit a working day: the i-th of a
    week is i days after Monday."""
    weeks = len(active)
    episode = np.full(active.shape, -1)
    for e, (b, start, end, _) in enumerate(spans):
        episode[start : end + 1, b] = e
    done = np.zeros(len(spans), dtype=bool)
    day = np.full(len(spans), np.nan)
    waiting = np.zeros(weeks, dtype=int)
    picks, left = [], []
    for t in range(weeks):
        open_now = [int(b) for b in np.flatnonzero(active[t]) if not done[episode[t, b]]]
        open_now.sort(key=lambda b: (-score[t, b], ties[t, b]))
        waiting[t] = len(open_now)
        for i, b in enumerate(open_now[:ceiling]):
            e = episode[t, b]
            done[e], day[e] = True, 7 * (t - spans[e][1]) + i
        picks.append(open_now[:ceiling])
        left.append(open_now[ceiling:])
    return {"waiting": waiting, "day": day, "picks": picks, "left": left}


OVERLOAD = ("followed_by_cases", "mean_cases_next_2_weeks", "share_in_largest_third")


def tier2_run(data: dict, group: np.ndarray, ceiling: int, order: str, draws: int = rm.TIE_DRAWS) -> dict:
    """Sums over the tie draws for one town, ceiling and order; `tier2_figures` turns sums into figures."""
    active = data["active"]
    spans = episodes(active, data["active_before"])
    ties = rm.tie_keys(active.size, draws).reshape(draws, *active.shape)
    seen = [e for e, span in enumerate(spans) if not span[3]]  # their first week is replayed
    out = {"draws": draws, "weeks": len(active), "new": len(seen), "waiting": 0.0, "most_waiting": 0, "reached": 0.0, "passed": 0.0,
           "days": [], "episodes": 0, "never": 0, "overload": {k: np.zeros(1 + len(OVERLOAD)) for k in ("first", "visited", "left")}, "runs": []}
    for d in range(draws):
        run = team_queue(active, spans, data[ORDERS[order]], ties[d], ceiling)
        waiting = run["waiting"]
        out["waiting"] += float(waiting.sum())
        out["most_waiting"] = max(out["most_waiting"], int(waiting.max(initial=0)))
        out["reached"] += float((waiting >= ceiling).sum())
        out["passed"] += float((waiting > ceiling).sum())
        days = run["day"][seen]
        out["days"] += days[~np.isnan(days)].tolist()
        out["episodes"] += len(seen)
        out["never"] += int(np.isnan(days).sum())
        for t in np.flatnonzero(waiting > ceiling):
            for name, chosen in (("first", run["picks"][t][:1]), ("visited", run["picks"][t]), ("left", run["left"][t])):
                for b in chosen:
                    out["overload"][name] += (1, data["later"][t, b] > 0, data["later"][t, b], group[b] == len(GROUPS) - 1)
        out["runs"].append((np.array([p[0] if p else -1 for p in run["picks"]]), waiting > ceiling))
    return out


def tier2_figures(parts: list[dict]) -> dict:
    """Figures over towns (weeks are then town-weeks)."""
    draws = parts[0]["draws"]
    weeks = sum(p["weeks"] for p in parts)
    days = np.array([x for p in parts for x in p["days"]], dtype=float)
    seen = sum(p["episodes"] for p in parts)
    new = sum(p["new"] for p in parts)
    out = {
        "weeks": weeks, "clusters_new": new, "new_clusters_per_week": new / weeks,
        "visits_needed_per_week": sum(p["waiting"] for p in parts) / draws / weeks, "most_waiting_in_a_week": max(p["most_waiting"] for p in parts),
        "weeks_reached_ceiling": sum(p["reached"] for p in parts) / draws, "weeks_passed_ceiling": sum(p["passed"] for p in parts) / draws,
        "share_visited_in_first_week": float((days < 7).sum() / seen) if seen else np.nan,
        "mean_days_until_visit": float(days.mean()) if len(days) else np.nan,
        "median_days_until_visit": float(np.median(days)) if len(days) else np.nan,
        "days_until_visit_90th": float(np.percentile(days, 90)) if len(days) else np.nan,
        "share_never_visited": sum(p["never"] for p in parts) / seen if seen else np.nan,
    }
    for name in ("first", "visited", "left"):
        total = sum(p["overload"][name] for p in parts)
        for i, measure in enumerate(OVERLOAD, start=1):
            out[f"overload_{name}_{measure}"] = float(total[i] / total[0]) if total[0] else np.nan
    return out


def same_first_pick(first: list[dict], second: list[dict]) -> float:
    """Over towns and draws: in the weeks both orders had more waiting than the ceiling, how often
    they sent the team to the same barangay first."""
    same = total = 0
    for a, b in zip(first, second):
        for (pick_a, over_a), (pick_b, over_b) in zip(a["runs"], b["runs"]):
            both = over_a & over_b
            same += int((pick_a[both] == pick_b[both]).sum())
            total += int(both.sum())
    return same / total if total else float("nan")


def flags_before(data: dict, cut_off: float) -> np.ndarray:
    """(clusters looked at, clusters flagged before, sum of their leads, barangay-weeks without a
    cluster, of them flagged). The lead is from the earliest flag in the `FLAG_WEEKS` weeks before the
    cluster, not reaching into the barangay's previous cluster."""
    flagged = data["model"] >= cut_off
    out = np.zeros(5)
    last_end: dict[int, int] = {}
    for b, start, end, _ in episodes(data["active"], data["active_before"]):  # by barangay, then time
        if start >= FLAG_WEEKS:
            first = max(start - FLAG_WEEKS, last_end.get(b, -1) + 1)
            hits = np.flatnonzero(flagged[first:start, b])
            out[:3] += (1, bool(len(hits)), start - (first + hits[0]) if len(hits) else 0)
        last_end[b] = end
    out[3:] = (~data["active"]).sum(), (flagged & ~data["active"]).sum()
    return out


def two_tiers(frames: dict, panels: dict, labels: pd.DataFrame, towns, registry, *, default: int, draws: int = rm.TIE_DRAWS,
              resamples: int = rm.RESAMPLES) -> pd.DataFrame:
    """`frames` and `panels` map a reporting delay to its ranked rows and its case panels by town;
    Tier 1 runs at the `default` delay only."""
    groups = size_groups(registry)
    ranked = frames[default]
    week_values = np.unique(ranked["origin"].to_numpy())
    counts = rm.week_counts(len(week_values), resamples)
    present = [t for t in towns if t.psgc in set(ranked["town_psgc"])]
    scopes = [(t.name, [t]) for t in present] + ([("All towns", present)] if len(present) > 1 else [])
    inputs = {(delay, t.psgc): two_tier_inputs(frame[frame["town_psgc"] == t.psgc], panels[delay][t.psgc])
              for delay, frame in frames.items() for t in present}
    size = {t.psgc: np.array([GROUPS.index(groups[c]) for c in inputs[(default, t.psgc)]["codes"]]) for t in present}
    out: list[dict] = []

    def add(part, delay, scope, measure, value, *, rows="all rows", cut_off="", ceiling="", schedule="", against="", group="all",
            low=np.nan, high=np.nan, number=np.nan):
        out.append({"part": part, "delay": delay, "rows": rows, "scope": scope, "cut_off": cut_off, "ceiling": ceiling,
                    "schedule": schedule, "against": against, "group": group, "measure": measure, "value": value, "low": low,
                    "high": high, "number": number})

    for rows_name, rule_name in (("all rows", "all rows"), ("usual-high rows only", "usual_high")):
        judged = {t.psgc: town_inputs(ranked[ranked["town_psgc"] == t.psgc], labels, rule_name) for t in present}
        for cut_off in CUT_OFFS:
            print(f"  tier 1: cut-off {cut_off}, {rows_name}", flush=True)
            measured = {}
            for t in present:
                data = inputs[(default, t.psgc)]
                rule = (data["model"] >= cut_off) | data["active"] | data["possible"]
                number = rule.sum(axis=1)
                keys = rm.tie_keys(rule.size, draws).reshape(draws, *rule.shape)
                for name, column in {RULE: None, **BASELINES}.items():
                    visited = rule[None] if name == RULE else None if column is None else same_number(data[column], keys, number)
                    measured[(t.psgc, name)] = tier1_measure(data, judged[t.psgc], rule, visited, size[t.psgc], week_values)
                measured[(t.psgc, "cluster_only")] = float(((data["active"] | data["possible"]) & (data["model"] < cut_off)).sum() / len(rule))
            for scope, members in scopes:
                replayed = np.isin(week_values, np.concatenate([inputs[(default, t.psgc)]["weeks"] for t in members]))
                pooled = {}
                for name in [RULE, *BASELINES]:
                    pooled[name], load = tier1_pool([measured[(t.psgc, name)] for t in members], counts, replayed)
                    common = {"rows": rows_name, "cut_off": cut_off, "schedule": name}
                    for (group, measure), (value, sample, number) in pooled[name].items():
                        low, high = rm.interval(sample)
                        add("tier1", default, scope, measure, value, group=group, low=low, high=high, number=number, **common)
                    for (group, measure), value in load.items():
                        add("tier1", default, scope, measure, value, group=group, **common)
                add("tier1", default, scope, "from_open_clusters_only_per_week", sum(measured[(t.psgc, "cluster_only")] for t in members),
                    rows=rows_name, cut_off=cut_off, schedule=RULE)
                for name in BASELINES:
                    for measure in (f"onsets_before_w{rm.LOOKBACK_WEEKS}", "no_cases_in_next_2_weeks"):
                        key = ("all", measure)
                        low, high = rm.interval(pooled[RULE][key][1] - pooled[name][key][1])
                        add("tier1", default, scope, measure, pooled[RULE][key][0] - pooled[name][key][0], rows=rows_name, cut_off=cut_off,
                            schedule=RULE, against=name, low=low, high=high, number=pooled[RULE][key][2])
    for delay in frames:
        for ceiling in CEILINGS:
            print(f"  tier 2: delay {delay}, ceiling {ceiling}", flush=True)
            runs = {(t.psgc, order): tier2_run(inputs[(delay, t.psgc)], size[t.psgc], ceiling, order, draws) for t in present for order in ORDERS}
            for scope, members in scopes:
                for order in ORDERS:
                    for measure, value in tier2_figures([runs[(t.psgc, order)] for t in members]).items():
                        add("tier2", delay, scope, measure, value, ceiling=ceiling, schedule=order)
                by_order = [[runs[(t.psgc, order)] for t in members] for order in ORDERS]
                add("tier2", delay, scope, "overload_same_first_pick", same_first_pick(*by_order), ceiling=ceiling)
        for cut_off in CUT_OFFS:
            for scope, members in scopes:
                clusters, flagged, leads, quiet, quiet_flagged = sum(flags_before(inputs[(delay, t.psgc)], cut_off) for t in members)
                for measure, value in (("clusters_looked_at", clusters), ("share_flagged_before", flagged / clusters if clusters else np.nan),
                                       ("mean_lead_weeks", leads / flagged if flagged else np.nan),
                                       ("share_of_other_weeks_flagged", quiet_flagged / quiet if quiet else np.nan)):
                    add("flags", delay, scope, measure, value, cut_off=cut_off)
    return pd.DataFrame(out)


def fixed_lengths(ranked: pd.DataFrame, labels: pd.DataFrame, towns, registry, *, draws: int = RANDOM_DRAWS,
           resamples: int = rm.RESAMPLES) -> pd.DataFrame:
    """Long-format rows: every town and all towns, all rows and usual-high rows, each k and skip."""
    week_values = np.unique(ranked["origin"].to_numpy())
    counts = rm.week_counts(len(week_values), resamples)
    groups = size_groups(registry)
    present = [t for t in towns if t.psgc in set(ranked["town_psgc"])]
    scopes = [(t.name, [t], list(town_ks(t))) for t in present]
    if len(present) > 1:
        scopes.append(("All towns", present, sorted(set().union(*(town_ks(t) for t in present)))))
    rows_names = {"all rows": "all rows", "usual-high rows only": "usual_high"}
    inputs = {(label, t.psgc): town_inputs(ranked[ranked["town_psgc"] == t.psgc], labels, rule)
              for label, rule in rows_names.items() for t in present}
    measured = {}  # (rows, town, k, skip, schedule)
    for town in present:
        for k in sorted(set().union(*(set(ks) for _, members, ks in scopes if town in members))):
            print(f"  replay: {town.name}, k = {k}", flush=True)
            data = inputs[("all rows", town.psgc)]
            group = np.array([GROUPS.index(groups[c]) for c in data["codes"]])
            for (skip, schedule), visited in town_schedules(data, k, draws).items():
                for rows_name in rows_names:  # the same visits, judged on different rows
                    measured[(rows_name, town.psgc, k, skip, schedule)] = measure(visited, inputs[(rows_name, town.psgc)], group, week_values)
    out = []
    for rows_name in rows_names:
        for scope, members, ks in scopes:
            for k in ks:
                for skip in SKIPS:
                    shares = {}
                    for schedule in SCHEDULES:
                        shares[schedule], coverage = pool([measured[(rows_name, t.psgc, k, skip, schedule)] for t in members], counts)
                        head = {"rows": rows_name, "scope": scope, "k": k, "skip": skip, "schedule": schedule, "against": ""}
                        for (group, name), (value, sample, number) in shares[schedule].items():
                            low, high = rm.interval(sample)
                            out.append({**head, "group": group, "measure": name, "value": value, "low": low, "high": high, "number": number})
                        for (group, name), value in coverage.items():
                            out.append({**head, "group": group, "measure": name, "value": value, "low": np.nan, "high": np.nan, "number": np.nan})
                    for first, other in PAIRS:
                        for (group, name), (value, sample, number) in shares[first].items():
                            if group != "all":
                                continue
                            low, high = rm.interval(sample - shares[other][(group, name)][1])
                            out.append({"rows": rows_name, "scope": scope, "k": k, "skip": skip, "schedule": first, "against": other,
                                        "group": group, "measure": name, "value": value - shares[other][(group, name)][0],
                                        "low": low, "high": high, "number": number})
    return pd.DataFrame(out)


def report(table: pd.DataFrame, label: str, default: int) -> str:
    banner = "**SYNTHETIC data: made-up cases. These numbers show that the code runs; they are not findings.**" if label == "SYNTHETIC" else ""
    w = rm.LOOKBACK_WEEKS
    out = [f"# {label} dispatch replay", "", banner, "",
           "**An indicator only.** A recommendation or visit is assumed not to change later cases, so nothing here shows cases prevented. "
           "Visits and days until a visit are simulated here; in the app the officer records status only, with no inspection form.", "",
           "## Rules, fixed before running", "",
           f"- **Tier 1:** every barangay with a model probability at or above the cut-off ({', '.join(f'{c:g}' for c in CUT_OFFS)}), or with an "
           "open Tier 2 cluster, confirmed or possible. No weekly limit. A barangay counts in every week it qualifies, since the app cannot know whether anything "
           "was done; *repeated* means recommended the week before too.",
           "- **Baselines:** the same number of recommendations as the rule in the same town and week, from the top of their own ranking; "
           f"ties random over {rm.TIE_DRAWS} seeded draws; random itself exact.",
           f"- **Onsets** as in the main report; *before* = recommended in one of the {w} weeks before (also {', '.join(map(str, rm.LOOKBACK_ALSO))}).",
           f"- **Tier 2 cluster:** {TIER2_MIN_CASES} or more cases in one purok in the {TIER2_WEEKS} latest known weeks, "
           "in the whole barangay where it has never reported puroks. Cases of a week with only a barangay total are never added to a purok: where a barangay that reports puroks could have reached the count with them, the cluster is only possible and is not replayed in Tier 2 (it does count for Tier 1). Where the number of puroks is registered and the cases cannot fit at 2 a purok, it is confirmed by count. In this replay a confirmed cluster lasts while the rule holds and gets one visit; if the rule stops first it is never visited.",
           f"- **Team (this replay only):** at most {', '.join(map(str, CEILINGS))} visits a week in each town, a ceiling and not a target. One a working day from "
           "Monday after the weekly decision, so days until a visit are rough. One a working day is the Daraga health office's figure: Daraga's ceiling of 5 "
           "is PROVISIONAL, and Legazpi's is assumed, not confirmed. The app itself assigns and caps no visits: the officer decides.",
           "- **Orders:** by model score, or by the cluster's case count. **Overload week:** more clusters waiting than the ceiling.",
           f"- **Flags before a cluster:** model at or above the cut-off in the {FLAG_WEEKS} weeks before the rule first holds.",
           "- Clusters already open in the first replayed week are queued but left out of the new, days and never-visited figures.",
           "- **Days to visit** (mean, median, 90th) are over visited clusters only; read them with the *never visited* share.",
           "- **Intervals** (Tier 1 and the secondary section): 95%, from resamples of whole weeks of onsets and recommendations, with each "
           "schedule held as it ran. Tier 2 figures have no intervals.", "",
           "**Limits.** The reporting delay makes the cluster rule fire late (Tier 2 is also shown at delay 0). In the SYNTHETIC file only "
           "six large barangays per town have puroks; the barangay fallback is easier to meet in large barangays.", ""]

    t1 = table[table["part"] == "tier1"]
    for rows_name, scope in t1[["rows", "scope"]].drop_duplicates().itertuples(index=False):
        mine = t1[(t1["rows"] == rows_name) & (t1["scope"] == scope)]
        out += [f"## Tier 1: {scope}, {rows_name} [{label}]", ""]
        for cut_off in CUT_OFFS:
            at = mine[mine["cut_off"] == cut_off]

            def line(schedule, measure, group="all", against=""):
                return at[(at["schedule"] == schedule) & (at["measure"] == measure) & (at["group"] == group) & (at["against"] == against)].iloc[0]

            def num(*a, digits=1, **kw):
                value = line(*a, **kw)["value"]
                return "n/a" if pd.isna(value) else f"{value:.{digits}f}"

            out += [f"### Cut-off {cut_off:g} [{label}]", "",
                    f"{num(RULE, 'recommended_per_week')} recommendations a week on average (most in a week {num(RULE, 'most_in_a_week', digits=0)}): "
                    f"{num(RULE, 'new_per_week')} new, {num(RULE, 'repeated_per_week')} repeated; "
                    f"{num(RULE, 'from_open_clusters_only_per_week', digits=2)} only because of an open cluster. "
                    f"{line(RULE, f'onsets_before_w{w}')['number']:.0f} onsets.", ""]
            out += _markdown(
                ["recommended by", *[f"onsets before, W = {x}" for x in (w, *rm.LOOKBACK_ALSO)], "only in the onset week",
                 "no cases in the next 2 weeks", "repeated per week", *[f"share to {g} third" for g in GROUPS]],
                [[s, *[_cell(line(s, f"onsets_before_w{x}")) for x in (w, *rm.LOOKBACK_ALSO)], _cell(line(s, f"onsets_only_in_onset_week_w{w}")),
                  _cell(line(s, "no_cases_in_next_2_weeks")), num(s, "repeated_per_week"),
                  *[num(s, "share_of_recommendations", g, digits=3) for g in GROUPS]] for s in [RULE, *BASELINES]])
            out += _markdown(["rule minus", f"onsets before, W = {w}", "no cases in the next 2 weeks"],
                             [[s, _cell(line(RULE, f"onsets_before_w{w}", against=s)), _cell(line(RULE, "no_cases_in_next_2_weeks", against=s))]
                              for s in BASELINES])

    t2 = table[table["part"] == "tier2"]
    for delay in t2["delay"].unique():
        for scope in t2["scope"].unique():
            mine = t2[(t2["delay"] == delay) & (t2["scope"] == scope)]
            out += [f"## Tier 2: {scope}, reporting delay {delay}{' (default)' if delay == default else ''} [{label}]", ""]

            def get(ceiling, order, measure, digits=1):
                value = mine[(mine["ceiling"] == ceiling) & (mine["schedule"] == order) & (mine["measure"] == measure)]["value"].iloc[0]
                return "n/a" if pd.isna(value) else f"{value:.{digits}f}"

            pairs = [(c, o) for c in CEILINGS for o in ORDERS]
            first = next(iter(ORDERS))
            out += [f"{get(CEILINGS[0], first, 'clusters_new', 0)} new clusters in {get(CEILINGS[0], first, 'weeks', 0)} "
                    f"{'town-weeks' if scope == 'All towns' else 'weeks'} ({get(CEILINGS[0], first, 'new_clusters_per_week', 2)} a week).", ""]
            out += _markdown(
                ["ceiling", "order", "visits needed per week", "most waiting", "weeks reached ceiling", "weeks passed ceiling",
                 "visited in first week", "days to visit: mean", "median", "90th", "never visited"],
                [[str(c), o, get(c, o, "visits_needed_per_week", 2), get(c, o, "most_waiting_in_a_week", 0), get(c, o, "weeks_reached_ceiling"),
                  get(c, o, "weeks_passed_ceiling"), get(c, o, "share_visited_in_first_week", 3), get(c, o, "mean_days_until_visit"),
                  get(c, o, "median_days_until_visit"), get(c, o, "days_until_visit_90th"), get(c, o, "share_never_visited", 3)] for c, o in pairs])
            out += [f"Overload weeks [{label}]", ""]
            out += _markdown(
                ["ceiling", "order", "first visit followed by cases", "visited followed by cases", "left waiting followed by cases",
                 "first visit: cases next 2 weeks", "left waiting: cases next 2 weeks", "first visit: in largest third", "same first pick"],
                [[str(c), o, get(c, o, "overload_first_followed_by_cases", 3), get(c, o, "overload_visited_followed_by_cases", 3),
                  get(c, o, "overload_left_followed_by_cases", 3), get(c, o, "overload_first_mean_cases_next_2_weeks", 2),
                  get(c, o, "overload_left_mean_cases_next_2_weeks", 2), get(c, o, "overload_first_share_in_largest_third", 3),
                  get(c, "", "overload_same_first_pick", 3)] for c, o in pairs])

    flags = table[table["part"] == "flags"]
    out += [f"## Model flags before the cluster rule fires [{label}]", ""]
    body = []
    for delay, scope, cut_off in flags[["delay", "scope", "cut_off"]].drop_duplicates().itertuples(index=False):
        mine = flags[(flags["delay"] == delay) & (flags["scope"] == scope) & (flags["cut_off"] == cut_off)].set_index("measure")["value"]
        body.append([scope, str(delay), f"{cut_off:g}", f"{mine['clusters_looked_at']:.0f}", f"{mine['share_flagged_before']:.3f}",
                     f"{mine['mean_lead_weeks']:.2f}", f"{mine['share_of_other_weeks_flagged']:.3f}"])
    out += _markdown(["scope", "delay", "cut-off", "clusters", "share flagged before", "mean lead (weeks)", "share of weeks without a cluster flagged"], body)
    return "\n".join(out)


def secondary_report(table: pd.DataFrame, towns, label: str) -> str:
    out = ["", "## Secondary: a fixed number of visits a week", "",
           "As if the team made routine rounds of k barangays a week. This is not how the team works; it is kept to compare rankings.", "",
           "- Each town visits k barangays a week, from its first test week, with no visits before it.",
           f"- **{SEQUENTIAL}:** barangays in PSGC order, k a week, round and round; averaged over every starting point. The health office's "
           "real order is not known; a full pass is a worst case. The skip rule does not apply to it.",
           f"- **{MODEL}** and **{LAST_WEEK}:** the k highest scores among the barangays not visited in the last S weeks; ties random, "
           f"averaged over {rm.TIE_DRAWS} seeded draws.",
           f"- **{RANDOM}:** any k of the eligible barangays. With a skip rule each week depends on the ones before, so it cannot be "
           f"worked out exactly: {RANDOM_DRAWS} seeded draws.",
           f"- **{RESERVED}:** k - 1 places by model score, one for the eligible barangay visited longest ago (never visited first, then "
           "the higher score). **Exploratory, not a change to dispatch.** With k = 3 the reserved place is a third of the visits.",
           f"- **Skip S:** {SKIPS[0]} weeks (main), also {SKIPS[1]} and {SKIPS[2]}.",
           f"- **Onsets** are those of the main report (the same censoring). *Visited before*: in one of the W weeks before; *only in the "
           f"onset week* is counted apart. **Positive weeks covered:** visited in that week or the {RECENT_WEEKS} before.",
           "- **Waits:** weeks from one visit of a barangay to the next, the start and end of the replay counting as visits, so a barangay "
           "never visited shows the length of the replay plus one week.",
           "- **Usual-high rows only:** the same visits, judged on those onsets and weeks only.",
           "- **Intervals:** 95%, from resamples of whole weeks of the onsets and positive weeks, with each schedule held as it ran. They "
           "do not cover how a schedule would have run in other weeks. Differences are paired on the same resamples.", ""]
    meanings = {t.name: town_ks(t) for t in towns}
    w = rm.LOOKBACK_WEEKS
    for rows_name, scope in table[["rows", "scope"]].drop_duplicates().itertuples(index=False):
        mine = table[(table["rows"] == rows_name) & (table["scope"] == scope)]
        out += [f"## Secondary: {scope}, {rows_name} [{label}]", ""]
        for k in mine["k"].unique():
            at_k = mine[mine["k"] == k]
            meaning = meanings[scope][k] if scope in meanings else "each town visits this many"

            def line(skip, schedule, measure, group="all", against=""):
                return at_k[(at_k["skip"] == skip) & (at_k["schedule"] == schedule) & (at_k["measure"] == measure)
                            & (at_k["group"] == group) & (at_k["against"] == against)].iloc[0]

            def share(*a, **kw):
                return _cell(line(*a, **kw))

            def plain(*a, digits=1, **kw):
                value = line(*a, **kw)["value"]
                return "n/a" if pd.isna(value) else f"{value:.{digits}f}"

            main_skip = SKIPS[0]
            number = line(main_skip, MODEL, f"onsets_visited_before_w{w}")["number"]
            positives = line(main_skip, MODEL, "positive_weeks_covered")["number"]
            out += [f"### k = {k} ({meaning}), skip {main_skip} weeks [{label}]", "",
                    f"{number:.0f} onsets, {positives:.0f} positive barangay-weeks.", ""]
            out += _markdown(
                ["schedule", *[f"onsets visited before, W = {x}" for x in (w, *rm.LOOKBACK_ALSO)], f"only in the onset week (W = {w})",
                 "positive weeks covered", "longest wait", "median barangay's longest wait", "never visited"],
                [[s, *[share(main_skip, s, f"onsets_visited_before_w{x}") for x in (w, *rm.LOOKBACK_ALSO)],
                  share(main_skip, s, f"onsets_visited_only_in_onset_week_w{w}"), share(main_skip, s, "positive_weeks_covered"),
                  plain(main_skip, s, "longest_wait_weeks"), plain(main_skip, s, "median_longest_wait_weeks"),
                  plain(main_skip, s, "barangays_never_visited")] for s in SCHEDULES])
            out += [f"Differences [{label}]", ""]
            out += _markdown(["first minus second", f"onsets visited before, W = {w}", "positive weeks covered"],
                             [[f"{a} minus {b}", share(main_skip, a, f"onsets_visited_before_w{w}", against=b),
                               share(main_skip, a, "positive_weeks_covered", against=b)] for a, b in PAIRS])
            out += [f"By barangay size (thirds by population within each town) [{label}]", ""]
            out += _markdown(
                ["schedule", "size", "barangays", "share of visits", "visits per barangay per year", "longest wait", "never visited",
                 f"onsets visited before, W = {w}", "positive weeks covered"],
                [[s, g, plain(main_skip, s, "barangays", g, digits=0), plain(main_skip, s, "share_of_visits", g, digits=3),
                  plain(main_skip, s, "visits_per_barangay_per_year", g), plain(main_skip, s, "longest_wait_weeks", g),
                  plain(main_skip, s, "barangays_never_visited", g),
                  f"{share(main_skip, s, f'onsets_visited_before_w{w}', g)} of {line(main_skip, s, f'onsets_visited_before_w{w}', g)['number']:.0f}",
                  share(main_skip, s, "positive_weeks_covered", g)] for s in SCHEDULES for g in GROUPS])
            out += [f"Other skip rules [{label}]", ""]
            out += _markdown(
                ["schedule", "skip (weeks)", f"onsets visited before, W = {w}", "positive weeks covered", "share of visits to the largest third",
                 "longest wait", "never visited"],
                [[s, str(skip), share(skip, s, f"onsets_visited_before_w{w}"), share(skip, s, "positive_weeks_covered"),
                  plain(skip, s, "share_of_visits", GROUPS[-1], digits=3), plain(skip, s, "longest_wait_weeks"),
                  plain(skip, s, "barangays_never_visited")] for s in SCHEDULES for skip in SKIPS[1:]])
    return "\n".join(out)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Replay the two tiers of dispatch.")
    parser.add_argument("--cases", action="append", help="a weekly case file; repeat for several (default: the SYNTHETIC file)")
    parser.add_argument("--label", choices=["SYNTHETIC", "REAL"], default="SYNTHETIC")
    parser.add_argument("--mode", action="append")
    parser.add_argument("--delay", action="append", type=int)
    parser.add_argument("--town", action="append")
    args = parser.parse_args(argv)
    if args.label == "REAL" and not args.cases:
        sys.exit("--label REAL needs --cases with the real file")
    files = case_files(args.cases or [str(synthetic_case_file())], args.delay, args.town, args.mode)
    folder = output_dirs(args.label)[1]
    split = SplitSettings()
    ranked, labels, towns, _, run_facts = collect(files, args.label, split, folder / "eval")
    registry = load_registry(paths.BARANGAYS, towns)
    given = sorted(set(run_facts["delays"].values()))
    if len(given) != 1:
        sys.exit("the replay needs the same reporting delay in every file")
    default = given[0]

    frames, panels = {}, {}
    for delay in dict.fromkeys((default, 0)):
        these = [replace(f, delay=delay) for f in files]
        if delay == default:
            frame = ranked
        else:  # the fits the sensitivity report saved
            frame = collect(these, args.label, split, folder / "eval", fits=("model", "case_only", "weather_only"), boosting=False)[0]
            frame = frame.merge(ranked[["psgc", "origin"]], on=["psgc", "origin"], how="inner", validate="one_to_one")
        _, data, _, calendar = prepare(these, args.label)
        frames[delay] = frame
        panels[delay] = {t: case_panel(data, calendar, sorted(frame[frame["town_psgc"] == t]["psgc"].unique()), delay)
                         for t in sorted(frame["town_psgc"].unique())}

    tiers = two_tiers(frames, panels, labels, towns, registry, default=default)
    secondary = fixed_lengths(ranked, labels, towns, registry)
    text = report(tiers, args.label, default) + "\n" + secondary_report(secondary, towns, args.label)
    table = pd.concat([tiers, secondary.assign(part="secondary", delay=default)], ignore_index=True)
    table.insert(0, "data_label", args.label)
    table.to_csv(folder / f"{args.label}_replay.csv", index=False, lineterminator="\n")
    (folder / f"{args.label}_replay.md").write_text(text + "\n", encoding="utf-8", newline="\n")
    print(f"Wrote {args.label}_replay.md and {args.label}_replay.csv in {folder.relative_to(paths.ROOT)}")


if __name__ == "__main__":
    main()
