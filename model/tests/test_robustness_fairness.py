import numpy as np
import pandas as pd
import pytest

from model.fairness import GROUPS, size_groups, town_fairness
from model.registry import load_registry
from model.robustness import ABLATIONS, judged_by, lose_reports, under_report
from model.features import FEATURE_DEFINITIONS
from model import paths
from model.towns import load_towns


def counts():
    return pd.DataFrame({
        "week": ["2026-W01", "2026-W01", "2026-W01", "2026-W02"] * 5,
        "barangay": [f"b{i}" for i in range(5) for _ in range(4)],
        "purok": ["1", "2", "3", ""] * 5,
        "cases": ["4"] * 20,
    })


def test_ablations_name_real_features():
    assert all(f in FEATURE_DEFINITIONS for removed in ABLATIONS.values() for f in removed)


def test_lost_reports_zero_whole_barangay_weeks():
    frame = counts()
    out = lose_reports(frame, 0.3, np.random.default_rng(1))
    zero = out.groupby(["barangay", "week"])["cases"].agg(lambda v: set(v))
    assert sum(v == {"0"} for v in zero) == 3  # 30% of 10 barangay-weeks
    assert all(v in ({"0"}, {"4"}) for v in zero)
    assert set(frame["cases"]) == {"4"}  # the input is not changed


def test_under_reporting_never_adds_cases():
    out = under_report(counts(), 0.5, np.random.default_rng(1))
    assert out["cases"].astype(int).between(0, 4).all()
    assert out["cases"].astype(int).sum() < 80
    assert (under_report(counts(), 1.0, np.random.default_rng(1))["cases"] == "4").all()


def test_damaged_scores_are_judged_by_the_undamaged_labels():
    truth = pd.DataFrame({"psgc": ["a", "b"], "origin": [1, 1], "y": [1.0, 0.0], "label_rule": ["usual_high"] * 2})
    ranked = truth.assign(y=[0.0, 1.0], model=[0.2, 0.9])
    out = judged_by(ranked, truth)
    assert out["y"].tolist() == [1.0, 0.0] and out["model"].tolist() == [0.2, 0.9]
    assert judged_by(ranked.iloc[:1], truth)["psgc"].tolist() == ["a"]  # fewer rows ranked: compare on those
    with pytest.raises(RuntimeError):
        judged_by(ranked.assign(origin=2), truth)


def test_size_groups_are_thirds_within_each_town():
    registry = load_registry(paths.BARANGAYS, load_towns())
    groups = size_groups(registry)
    for town in {b.town_psgc for b in registry}:
        mine = [b for b in registry if b.town_psgc == town]
        sizes = {g: [b.population for b in mine if groups[b.psgc] == g] for g in GROUPS}
        assert max(len(v) for v in sizes.values()) - min(len(v) for v in sizes.values()) <= 1
        assert max(sizes["small"]) <= min(sizes["middle"]) and max(sizes["middle"]) <= min(sizes["large"])


def test_fairness_by_hand():
    # 3 barangays, 10 weeks. The score always puts "l" first; "s" and "l" are each positive in week 6.
    rows = pd.DataFrame([
        {"psgc": c, "town_psgc": "t", "origin": w, "y": float(w == 6 and c in "sl"), "label_rule": "usual_high",
         "model": {"s": 1.0, "m": 2.0, "l": 3.0}[c]}
        for w in range(10) for c in "sml"
    ]).sort_values(["origin", "psgc"]).reset_index(drop=True)
    out = pd.DataFrame(town_fairness(rows, rows, {"s": "small", "m": "middle", "l": "large"}, [1], ["model"], draws=3, resamples=50))

    def value(group, measure):
        return out[(out["group"] == group) & (out["measure"] == measure)]["value"].iloc[0]

    assert value("large", "share_of_top_k") == 1 and value("small", "share_of_top_k") == 0
    assert value("large", "recall_at_k") == 1 and value("small", "recall_at_k") == 0
    assert value("large minus small", "recall_at_k") == 1
    assert value("large", "precision_of_picks") == pytest.approx(0.1)
    assert value("large", "share_of_positives") == 0.5


def test_fairness_random_is_exact():
    # 4 barangays, 2 places: every row is in the top 2 half of the time, whatever the draws.
    rows = pd.DataFrame([
        {"psgc": c, "town_psgc": "t", "origin": w, "y": float(w == 10 and c == "a"), "label_rule": "usual_high", "random": 0.0}
        for w in range(20) for c in "abcd"
    ])
    out = pd.DataFrame(town_fairness(rows, rows, {"a": "small", "b": "small", "c": "large", "d": "large"}, [2], ["random"], draws=3, resamples=50))

    def value(group, measure):
        return out[(out["group"] == group) & (out["measure"] == measure)]["value"].iloc[0]

    assert value("small", "share_of_top_k") == 0.5
    assert value("small", "recall_at_k") == 0.5
    assert value("small", "precision_of_picks") == pytest.approx(1 / 40)
    # up to 4 weeks before the onset in week 10, each a half chance: 1 - 0.5**4
    assert value("small", "onsets_caught_share") == pytest.approx(0.9375)
