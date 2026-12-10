"""Ranking metrics over pooled walk-forward predictions, with one tie rule for every method and a
bootstrap over whole weeks.

TIE RULE. Equal scores are ordered at random. Every metric is computed over `draws` seeded random
orders and averaged; the same orders are used for every method. The random method itself, where
every row ties, is not drawn: its metrics are worked out exactly (see `random_*`).

RELEVANCE is the label (0 or 1). Precision@k is the number of positives among the first k, divided
by k. NDCG@k uses a discount of 1/log2(position+1) and is divided by the best possible order. Both
are computed for each town and decision week and averaged over those with at least one positive.
PR-AUC is average precision over all the rows pooled.

BOOTSTRAP. Calendar weeks are drawn with replacement (all barangays and towns of a drawn week come
together), the same draws for every method, so differences between methods are paired. Intervals
are the 2.5th and 97.5th percentiles.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

SEED = 20261207
TIE_DRAWS = 10
RESAMPLES = 1000
LOOKBACK_WEEKS = 4  # the main window
LOOKBACK_ALSO = (2, 8)
CENSOR_WEEKS = max(LOOKBACK_WEEKS, *LOOKBACK_ALSO)  # one onset set for every window
ONSET_ROWS_BEFORE = 2  # decision weeks before an onset that count on "onset rows"


def tie_keys(n: int, draws: int = TIE_DRAWS, seed: int = SEED) -> np.ndarray:
    """One random key per row and draw: the second sort key behind the score."""
    return np.random.default_rng(seed).random((draws, n))


def week_counts(weeks: int, resamples: int = RESAMPLES, seed: int = SEED) -> np.ndarray:
    """How often each week is drawn in each resample: (resamples, weeks)."""
    return np.random.default_rng(seed + 1).multinomial(weeks, np.full(weeks, 1 / weeks), size=resamples)


def interval(samples: np.ndarray) -> tuple[float, float]:
    good = samples[~np.isnan(samples)]
    if not len(good):
        return float("nan"), float("nan")
    return float(np.percentile(good, 2.5)), float(np.percentile(good, 97.5))


@dataclass
class Grouped:
    """The rows of an evaluation set: parallel arrays, `week` as 0..W-1 and `group` as town-week."""

    y: np.ndarray
    week: np.ndarray
    group: np.ndarray
    group_week: np.ndarray
    weeks: int


def grouped(rows: pd.DataFrame, week_values: np.ndarray) -> Grouped:
    """`week_values` are the sorted decision weeks the bootstrap draws from."""
    week = np.searchsorted(week_values, rows["origin"].to_numpy())
    group = rows.groupby(["town_psgc", "origin"], sort=True).ngroup().to_numpy()
    group_week = np.zeros(group.max() + 1, dtype=int)
    group_week[group] = week
    return Grouped(rows["y"].to_numpy(dtype=float), week, group, group_week, len(week_values))


def ranks_in_group(score: np.ndarray, key: np.ndarray, group: np.ndarray) -> np.ndarray:
    """1 for the first of its group: highest score, ties by the random key."""
    order = np.lexsort((key, -score, group))
    sizes = np.bincount(group)
    position = np.arange(len(score)) - np.repeat(np.cumsum(sizes) - sizes, sizes)
    rank = np.empty(len(score), dtype=int)
    rank[order] = position + 1
    return rank


def precision_ndcg(score: np.ndarray, g: Grouped, k: int, keys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Per town-week values averaged over the tie draws; NaN where the town-week has no positive."""
    groups = len(g.group_week)
    positives = np.bincount(g.group, weights=g.y, minlength=groups)
    discount = 1 / np.log2(np.arange(2, k + 2))
    ideal = np.concatenate([[0.0], np.cumsum(discount)])[np.minimum(positives, k).astype(int)]
    precision, ndcg = np.zeros(groups), np.zeros(groups)
    for key in keys:
        rank = ranks_in_group(score, key, g.group)
        hit = (rank <= k) & (g.y == 1)
        precision += np.bincount(g.group[hit], minlength=groups) / k
        ndcg += np.bincount(g.group[hit], weights=discount[rank[hit] - 1], minlength=groups)
    nothing = positives == 0
    precision = precision / len(keys)
    ndcg = ndcg / len(keys) / np.where(nothing, 1, ideal)
    precision[nothing], ndcg[nothing] = np.nan, np.nan
    return precision, ndcg


def random_precision_ndcg(g: Grouped, k: int) -> tuple[np.ndarray, np.ndarray]:
    """What `precision_ndcg` gives on average for a random order, worked out exactly (no draws).

    In a town-week of n rows with p positives, each place of the order holds a positive with chance
    p/n, so Precision@k = min(k,n)/k * p/n and the expected DCG is p/n times the discounts of the
    first min(k,n) places. NaN where the town-week has no positive."""
    groups = len(g.group_week)
    n = np.bincount(g.group, minlength=groups).astype(float)
    p = np.bincount(g.group, weights=g.y, minlength=groups)
    take = np.minimum(k, n).astype(int)
    cumulative = np.concatenate([[0.0], np.cumsum(1 / np.log2(np.arange(2, k + 2)))])
    nothing = p == 0
    with np.errstate(invalid="ignore", divide="ignore"):
        precision = take / k * p / n
        ndcg = p / n * cumulative[take] / cumulative[np.minimum(p, k).astype(int)]
    precision[nothing], ndcg[nothing] = np.nan, np.nan
    return precision, ndcg


def _random_average_precision(n: np.ndarray, p: np.ndarray, harmonic: np.ndarray) -> np.ndarray:
    """The expected average precision of a random order of n items, p of them positive:
    (H_n + (p-1)/(n-1) * (n - H_n)) / n, with H_n the n-th harmonic number."""
    n, p = np.asarray(n, dtype=int), np.asarray(p, dtype=float)
    h = harmonic[n]
    with np.errstate(invalid="ignore", divide="ignore"):
        value = np.where(n > 1, (h + (p - 1) / (n - 1) * (n - h)) / n, 1.0)
    return np.where(p > 0, value, np.nan)


def random_pr_auc(g: Grouped, counts: np.ndarray) -> tuple[float, np.ndarray]:
    """PR-AUC of a random order, exactly, and in every resample (a drawn week's rows count once per draw)."""
    n_week = np.bincount(g.week, minlength=g.weeks).astype(float)
    p_week = np.bincount(g.week, weights=g.y, minlength=g.weeks)
    n_all = np.concatenate([[len(g.y)], (counts @ n_week).astype(int)])
    p_all = np.concatenate([[g.y.sum()], counts @ p_week])
    harmonic = np.concatenate([[0.0], np.cumsum(1 / np.arange(1, int(n_all.max()) + 1))])
    values = _random_average_precision(n_all, p_all, harmonic)
    return float(values[0]), values[1:]


def random_in_top_k(g: Grouped, k: int) -> np.ndarray:
    """The chance that each row is in the top k of its town-week under a random order."""
    size = np.bincount(g.group)[g.group].astype(float)
    return np.minimum(k, size) / size


def random_onset_results(chance: dict[tuple[str, int], float], onsets: list[tuple[str, int, list[int]]]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """`onset_results` for a random order, exactly: expected values in arrays of shape (1, onsets).
    Different weeks are ordered independently, so the first week of a window to be in the top k is
    week w with chance q_w times the chance that no earlier week was. `lead` holds the expected lead
    (chance of that first week times its lead), 0 where the onset is never caught before."""
    before, at, lead = (np.zeros((1, len(onsets))) for _ in range(3))
    for i, (code, onset, window) in enumerate(onsets):
        none_yet = 1.0
        for week in (w for w in window if w < onset):
            first = none_yet * chance[(code, week)]
            before[0, i] += first
            lead[0, i] += first * (onset - week)
            none_yet -= first
        at[0, i] = none_yet * chance[(code, onset)]
    return before, at, lead


def mean_with_interval(values: np.ndarray, g: Grouped, counts: np.ndarray) -> tuple[float, np.ndarray]:
    """Mean over the town-weeks that have a value, and its value in every resample."""
    valid = ~np.isnan(values)
    filled = np.where(valid, values, 0.0)
    total = np.bincount(g.group_week, weights=filled, minlength=g.weeks)
    number = np.bincount(g.group_week, weights=valid.astype(float), minlength=g.weeks)
    with np.errstate(invalid="ignore"):
        samples = (counts @ total) / (counts @ number)
    return (float(filled.sum() / valid.sum()) if valid.any() else float("nan")), samples


def average_precision(y_sorted: np.ndarray, weight_sorted: np.ndarray) -> float:
    """Average precision of rows already in ranked order, each counted `weight` times."""
    hits = np.cumsum(weight_sorted * y_sorted)
    if hits[-1] == 0:
        return float("nan")
    seen = np.cumsum(weight_sorted)
    precision = np.divide(hits, seen, out=np.zeros_like(hits, dtype=float), where=seen > 0)
    return float((weight_sorted * y_sorted * precision).sum() / hits[-1])


def pr_auc(score: np.ndarray, g: Grouped, keys: np.ndarray, counts: np.ndarray) -> tuple[float, np.ndarray]:
    """The pooled average precision (mean over tie draws) and its value in every resample.
    Resample r uses tie draw r modulo the number of draws."""
    orders = [np.lexsort((key, -score)) for key in keys]
    point = float(np.mean([average_precision(g.y[o], np.ones(len(o))) for o in orders]))
    samples = np.empty(len(counts))
    for r, drawn in enumerate(counts):
        o = orders[r % len(orders)]
        samples[r] = average_precision(g.y[o], drawn[g.week[o]].astype(float))
    return point, samples


# ---- onsets and lead time ------------------------------------------------------------------------------

def find_onsets(labels: pd.DataFrame, evaluated: set[tuple[str, int]], lookback: int = LOOKBACK_WEEKS) -> tuple[list[tuple[str, int, list[int]]], int]:
    """An onset is the first positive decision week of a run of consecutive positive weeks.

    `labels` holds every labelled row (psgc, origin, y); `evaluated` the (psgc, origin) pairs that
    were ranked. The look-back window of an onset is the `lookback` weeks before it, but not before
    the previous run ended, plus the onset week itself. An onset whose window is not wholly ranked
    (it starts before the first test week, or has a gap) is censored: returned only as a count.
    Returns (onsets as (psgc, week, window weeks), censored count)."""
    onsets, censored = [], 0
    for code, mine in labels.dropna(subset=["y"]).groupby("psgc"):
        weeks = mine.sort_values("origin")
        previous_positive: int | None = None
        last_week: int | None = None
        for origin, y in zip(weeks["origin"].astype(int), weeks["y"]):
            if y == 1:
                starts = not (previous_positive is not None and previous_positive == origin - 1)
                if starts and (code, origin) in evaluated:
                    floor = origin - lookback
                    if previous_positive is not None:
                        floor = max(floor, previous_positive + 1)
                    window = list(range(floor, origin + 1))
                    # a run already under way when the labels begin has no known onset
                    if last_week is None or any((code, w) not in evaluated for w in window):
                        censored += 1
                    else:
                        onsets.append((code, origin, window))
                previous_positive = origin
            last_week = origin
    return onsets, censored


def onset_rows(labels: pd.DataFrame, before: int = ONSET_ROWS_BEFORE) -> pd.DataFrame:
    """The relevance used to judge only the start of outbreaks, leaving the stored label alone.

    For every labelled row: `relevant` is 1 for the onset week of a run and the `before` weeks
    leading to it (not reaching into the previous run), 0 otherwise; `keep` is False for the later
    positive weeks of a run (and for a run already under way when the labels begin), which are taken
    out of the ranking: flagging an outbreak already under way is neither right nor wrong here."""
    frames = []
    for code, mine in labels.dropna(subset=["y"]).groupby("psgc"):
        weeks = mine.sort_values("origin")
        origins = [int(o) for o in weeks["origin"]]
        positive = {o for o, y in zip(origins, weeks["y"]) if y == 1}
        onsets = [o for o in sorted(positive) if o - 1 not in positive and o != origins[0]]
        relevant = set()
        for onset in onsets:
            relevant.add(onset)
            for week in range(onset - 1, onset - before - 1, -1):
                if week in positive:
                    break
                relevant.add(week)
        later = positive - set(onsets)
        frames.append(pd.DataFrame({
            "psgc": code, "origin": origins,
            "relevant": [float(o in relevant and o not in later) for o in origins],
            "keep": [o not in later for o in origins],
        }))
    return pd.concat(frames, ignore_index=True)


def onset_results(in_top: list[set[tuple[str, int]]], onsets: list[tuple[str, int, list[int]]]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """For every tie draw and onset: caught before it (0/1), first entry only in the onset week (0/1),
    and the lead in weeks (NaN unless caught before). Arrays of shape (draws, onsets)."""
    before = np.zeros((len(in_top), len(onsets)))
    at = np.zeros_like(before)
    lead = np.full_like(before, np.nan)
    for d, top in enumerate(in_top):
        for i, (code, onset, window) in enumerate(onsets):
            first = next((w for w in window if (code, w) in top), None)
            if first is None:
                continue
            if first < onset:
                before[d, i], lead[d, i] = 1, onset - first
            else:
                at[d, i] = 1
    return before, at, lead
