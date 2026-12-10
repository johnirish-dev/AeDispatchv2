"""The exact random baseline against many random orders."""

import numpy as np
import pandas as pd
import pytest

from model import ranking_metrics as rm


def rows(seed=5, towns=2, weeks=6, per=9):
    rng = np.random.default_rng(seed)
    n = towns * weeks * per
    frame = pd.DataFrame({
        "town_psgc": np.repeat([f"t{i}" for i in range(towns)], weeks * per),
        "origin": np.tile(np.repeat(np.arange(weeks), per), towns),
        "y": (rng.random(n) < 0.2).astype(float),
    })
    return frame, rm.grouped(frame, np.arange(weeks))


@pytest.mark.parametrize("k", [1, 3, 20])
def test_precision_and_ndcg_match_many_draws(k):
    _, g = rows()
    keys = rm.tie_keys(len(g.y), 6000, seed=1)
    drawn_p, drawn_n = rm.precision_ndcg(np.zeros(len(g.y)), g, k, keys)
    exact_p, exact_n = rm.random_precision_ndcg(g, k)
    assert np.array_equal(np.isnan(drawn_p), np.isnan(exact_p))
    ok = ~np.isnan(exact_p)
    assert np.allclose(drawn_p[ok], exact_p[ok], atol=0.02)
    assert np.allclose(drawn_n[ok], exact_n[ok], atol=0.03)


def test_pr_auc_matches_many_orders():
    _, g = rows()
    counts = np.ones((1, g.weeks), dtype=int)
    exact, _ = rm.random_pr_auc(g, counts)
    drawn = np.mean([rm.average_precision(g.y[np.random.default_rng(i).permutation(len(g.y))], np.ones(len(g.y))) for i in range(4000)])
    assert exact == pytest.approx(drawn, abs=0.005)


def test_pr_auc_two_items():
    g = rm.Grouped(np.array([1.0, 0.0]), np.array([0, 0]), np.array([0, 0]), np.array([0]), 1)
    assert rm.random_pr_auc(g, np.ones((1, 1), dtype=int))[0] == pytest.approx(0.75)  # AP is 1 or 0.5


def test_pr_auc_resample_counts_each_week_by_draws():
    _, g = rows()
    counts = np.zeros((2, g.weeks), dtype=int)
    counts[0, 0] = g.weeks  # only week 0, drawn every time
    counts[1] = 1
    point, samples = rm.random_pr_auc(g, counts)
    assert samples[1] == pytest.approx(point)
    assert samples[0] != pytest.approx(point)


def test_onsets_match_many_draws():
    # five barangays of one town over eight weeks, two onsets with their look-back windows
    panel = pd.DataFrame({"town_psgc": "t", "psgc": np.repeat([f"b{i}" for i in range(5)], 8),
                          "origin": np.tile(np.arange(8), 5), "y": 0.0}).sort_values(["origin", "psgc"]).reset_index(drop=True)
    gp = rm.grouped(panel, np.arange(8))
    pairs = list(zip(panel["psgc"], panel["origin"]))
    onsets = [("b0", 5, [2, 3, 4, 5]), ("b3", 3, [1, 2, 3])]
    chance = dict(zip(pairs, rm.random_in_top_k(gp, 2)))
    assert all(v == pytest.approx(2 / 5) for v in chance.values())
    before, at, lead = rm.random_onset_results(chance, onsets)
    keys = rm.tie_keys(len(panel), 4000, seed=2)
    tops = [{pairs[i] for i in np.flatnonzero(rm.ranks_in_group(np.zeros(len(panel)), key, gp.group) <= 2)} for key in keys]
    d_before, d_at, d_lead = rm.onset_results(tops, onsets)
    assert before[0] == pytest.approx(d_before.mean(axis=0), abs=0.03)
    assert at[0] == pytest.approx(d_at.mean(axis=0), abs=0.03)
    assert lead[0] == pytest.approx(np.nansum(d_lead, axis=0) / len(keys), abs=0.05)
