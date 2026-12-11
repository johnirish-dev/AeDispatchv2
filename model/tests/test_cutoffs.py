import numpy as np
import pandas as pd

from model.cutoffs import (DEFAULT, MIN_PAST_WEEKS, MULTIPLES, base_rate_boundaries, fold_boundaries, level_counts, level_of,
                           model_cut_offs, precision_boundaries, workload_boundary)


def test_base_rate_boundaries_are_multiples_of_the_share_of_positives():
    y = np.array([1] + [0] * 99, dtype=float)
    assert np.allclose(base_rate_boundaries(y), [0.01 * m for m in MULTIPLES])


def test_precision_boundary_is_the_lowest_probability_that_still_reaches_the_target():
    p = np.array([0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0.05] * 1)
    y = np.array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0], dtype=float)
    # shares from the top: 0, 1/2, 1/3, 1/4, 1/5, 1/6, 1/7, 1/8, 1/9, 1/10
    assert precision_boundaries(p, y) == [0.05, 0.4, 0.7]
    assert precision_boundaries(p, np.zeros(10)) == [None, None, None]


def test_rows_with_one_probability_are_not_split():
    p, y = np.array([0.5, 0.5, 0.5, 0.5]), np.array([1.0, 0, 0, 0])
    assert precision_boundaries(p, y) == [0.5, 0.5, None]


def test_workload_boundary_gives_the_average_number_a_week():
    p = np.arange(100) / 100
    bound = workload_boundary(p, town_weeks=10, per_week=2)
    assert (p >= bound).sum() == 20


def test_a_level_starts_at_its_boundary_and_a_missing_boundary_is_never_given():
    p = np.array([0.01, 0.1, 0.3, 0.9])
    assert level_of(p, [0.1, 0.3, 0.9]).tolist() == [0, 1, 2, 3]
    assert level_of(p, [None, 0.3, None]).tolist() == [0, 0, 2, 2]


def test_a_fold_uses_only_outcomes_known_when_it_began():
    weeks = MIN_PAST_WEEKS + 10
    rows = pd.DataFrame({"origin": np.repeat(np.arange(weeks), 2), "town_psgc": "t"})
    rows["fold_start"], rows["label_known"] = rows["origin"], rows["origin"] + 4
    rows["y"], rows["model"] = 1.0, 0.5
    by_fold = fold_boundaries(rows)
    assert min(by_fold) == MIN_PAST_WEEKS + 3  # weeks 0 to 51 are all known four weeks after week 51
    later = rows.copy()
    later.loc[later["origin"] >= min(by_fold), "y"] = 0.0
    assert fold_boundaries(later)[min(by_fold)][DEFAULT] == by_fold[min(by_fold)][DEFAULT]


def test_level_counts_give_the_typical_and_the_busiest_week():
    levels = np.array([[0, 0, 2], [3, 2, 0], [0, 0, 0]])
    counted = level_counts(levels)
    assert counted["week"] == 1 and counted["busiest"].tolist() == [1, 0, 1, 1]
    assert counted["median"].tolist() == [2, 0, 1, 0] and counted["most"].tolist() == [3, 0, 1, 1]


def test_the_model_files_cut_offs_are_provisional_and_in_order():
    y = np.array([1.0] * 60 + [0.0] * 5940)
    cuts = model_cut_offs(pd.DataFrame({"y": y}))
    assert cuts["status"] == "PROVISIONAL" and cuts["tier1_from"] == "elevated"
    assert cuts["moderate"] < cuts["elevated"] < cuts["high"]
    assert model_cut_offs(pd.DataFrame({"y": y[:40]})) is None
