"""Metrics, tie rule, bootstrap, onsets and the baselines, against hand calculations."""

import json
import math

import numpy as np
import pandas as pd
import pytest
from sklearn.metrics import average_precision_score

from model import baselines
from model import ranking_metrics as rm
from model.evaluate import METHODS, evaluate, report, town_ks
from model.tests.fixtures import SHARED
from model.tests.model_fixtures import CALENDAR, D, L, REGISTRY, START, TOWNS, load_town, weather_table


def one_group(scores, gains):
    rows = pd.DataFrame({"town_psgc": D, "origin": 1, "y": gains})
    return rm.grouped(rows, np.array([1])), np.array(scores, dtype=float)


def test_precision_and_ndcg_match_the_hand_cases_shared_with_the_app():
    for case in json.loads((SHARED / "ranking_metrics.json").read_text(encoding="utf-8"))["cases"]:
        g, score = one_group(case["scores"], case["gains"])
        precision, ndcg = rm.precision_ndcg(score, g, case["k"], rm.tie_keys(len(score)))
        assert precision[0] == pytest.approx(case["precision"]), case["name"]
        assert ndcg[0] == pytest.approx(case["ndcg"]), case["name"]


def test_precision_counts_every_positive_in_the_top_k_even_with_more_than_k_positives():
    g, score = one_group([1, 2, 3, 4, 5], [0, 0, 1, 1, 1])
    precision, ndcg = rm.precision_ndcg(score, g, 2, rm.tie_keys(5))
    assert precision[0] == 1 and ndcg[0] == pytest.approx(1)


def test_tied_scores_average_out_to_chance():
    g, score = one_group([0] * 10, [1, 1] + [0] * 8)
    precision, _ = rm.precision_ndcg(score, g, 3, rm.tie_keys(10, draws=4000))
    assert precision[0] == pytest.approx(0.2, abs=0.01)  # 2 positives among 10


def test_a_week_without_positives_is_left_out_of_the_mean():
    rows = pd.DataFrame({"town_psgc": D, "origin": [1, 1, 2, 2], "y": [1, 0, 0, 0]})
    g = rm.grouped(rows, np.array([1, 2]))
    precision, _ = rm.precision_ndcg(np.array([2.0, 1, 2, 1]), g, 1, rm.tie_keys(4))
    assert precision[0] == 1 and math.isnan(precision[1])
    point, samples = rm.mean_with_interval(precision, g, rm.week_counts(2, 200))
    assert point == 1 and set(samples[~np.isnan(samples)]) == {1.0}


def test_average_precision_agrees_with_scikit_learn_and_weights_mean_repeats():
    rng = np.random.default_rng(3)
    score, y = rng.random(200), (rng.random(200) < 0.1).astype(float)
    order = np.argsort(-score)
    assert rm.average_precision(y[order], np.ones(200)) == pytest.approx(average_precision_score(y, score))
    weight = rng.integers(0, 3, 200).astype(float)
    repeated = np.repeat(order, weight[order].astype(int))
    assert rm.average_precision(y[order], weight[order]) == pytest.approx(average_precision_score(y[repeated], score[repeated]))


def test_resamples_draw_whole_weeks_and_are_seeded():
    counts = rm.week_counts(30, 50)
    assert (counts.sum(axis=1) == 30).all() and np.array_equal(counts, rm.week_counts(30, 50))


def test_onsets_lookback_and_censoring():
    labels = pd.DataFrame({"psgc": "a", "origin": range(30), "y": 0.0})
    labels.loc[labels.origin.isin([3, 12, 13, 15, 25]), "y"] = 1.0
    evaluated = {("a", w) for w in range(5, 30)}
    onsets, censored = rm.find_onsets(labels, evaluated)
    # week 3 is before testing; 13 continues the run begun at 12; 15 may look back only to week 14
    assert [(o, w[0]) for _, o, w in onsets] == [(15, 14), (25, 17)] and censored == 1  # 12 would need week 4
    assert rm.find_onsets(labels, {("a", w) for w in range(30)}, lookback=2)[1] == 0


def test_caught_before_at_onset_and_missed():
    onsets = [("a", 10, [8, 9, 10]), ("b", 10, [8, 9, 10]), ("c", 10, [8, 9, 10])]
    top = {("a", 8), ("a", 9), ("b", 10), ("c", 7)}
    before, at, lead = rm.onset_results([top], onsets)
    assert before.tolist() == [[1, 0, 0]] and at.tolist() == [[0, 1, 0]] and lead[0, 0] == 2 and math.isnan(lead[0, 1])


def test_upri_ratio_and_alarm():
    history = np.array([1.0] * 26 + [9.0] * 2 + [2.0] * 4)  # baseline 1, guard ignored, recent 2
    assert baselines.upri_ratio(history) == pytest.approx(2.0)
    assert baselines.upri_ratio(history[1:]) is None
    assert baselines.upri_ratio(np.array([0.0] * 28 + [1.0, 0, 0, 0])) == math.inf
    assert baselines.upri_ratio(np.zeros(32)) == 0
    assert baselines.upri_state(False, 1.33) and baselines.upri_state(True, 1.0) and not baselines.upri_state(False, 1.0)
    assert not baselines.upri_state(True, 0.72)
    order = [baselines.upri_score(True, math.inf), baselines.upri_score(True, 2.0), baselines.upri_score(False, 1.2),
             baselines.upri_score(False, 0.0), baselines.upri_score(False, None)]
    assert order == sorted(order, reverse=True) and len(set(order)) == 5


def test_the_se1_score_matches_the_se1_code():
    for case in json.loads((SHARED / "se1_formula.json").read_text(encoding="utf-8"))["cases"]:
        want = case["expected"]
        weather = baselines.se1_weather_index(case["temp"], case["rain"])
        cases = baselines.se1_case_index(case["this_week"], case["last_week"], case["population"])
        assert weather == pytest.approx(want["weather"]) and cases == pytest.approx(want["cases"]), case["name"]
        assert baselines.SE1_MISSING == pytest.approx({k: want[k] for k in ("household", "field", "symptom")})
        assert baselines.se1_score(cases, weather, case["density_ratio"]) == pytest.approx(want["score"]), case["name"]


def test_baseline_scores_use_only_what_was_known(tmp_path):
    counts = {(b.psgc, w): (w - START) % 5 for w in range(START, START + 60) for b in REGISTRY if b.town_psgc == D}
    later = {k: (v + 50 if k[1] >= START + 39 else v) for k, v in counts.items()}  # unknown at week 40 (delay 2)
    daily_dates = [(CALENDAR.weeks[START - 4].start + pd.Timedelta(days=i)).isoformat() for i in range(7 * 70)]
    daily = pd.DataFrame({"date": daily_dates, "tmean_c": 27.0, "precip_mm": [float(i % 9) for i in range(len(daily_dates))]})
    changed = daily.copy()
    changed.loc[changed.date >= CALENDAR.weeks[START + 40].start.isoformat(), ["tmean_c", "precip_mm"]] = [33.0, 200.0]
    a = load_town(tmp_path, D, counts, delay=2, name="a.csv")
    b = load_town(tmp_path, D, later, delay=2, name="b.csv")
    at = START + 40
    for frames in (
        [baselines.upri_scores(x, CALENDAR) for x in (a, b)],
        [baselines.se1_scores(x, registry=REGISTRY, daily={D: w}, calendar=CALENDAR) for x, w in ((a, daily), (b, changed))],
    ):
        first, second = (f[f.origin == at].reset_index(drop=True) for f in frames)
        assert len(first) == 3
        pd.testing.assert_frame_equal(first, second)


def test_the_capacity_k_and_its_meaning():
    assert town_ks(TOWNS[0]) == {1: "capacity", 4: "also reported"}
    assert town_ks(TOWNS[1]) == {3: "not a real capacity", 4: "not a real capacity", 5: "not a real capacity"}


def test_the_evaluation_and_its_report_on_made_up_scores():
    rng = np.random.default_rng(1)
    rows = pd.DataFrame([(b.psgc, b.town_psgc, START + w) for w in range(40) for b in REGISTRY], columns=["psgc", "town_psgc", "origin"])
    rows["y"] = (rng.random(len(rows)) < 0.15).astype(float)
    rows["label_rule"] = np.where(rows.origin < START + 5, "short_history_floor", "usual_high")
    for method in METHODS:
        rows[method] = rng.random(len(rows))
    rows["model"] = rows["y"] + rng.random(len(rows)) * 0.1  # nearly perfect
    rows["random"] = 0.0
    table, facts = evaluate(rows, rows[["psgc", "town_psgc", "origin", "y", "label_rule"]], TOWNS, draws=3, resamples=100)
    assert set(table.scope) == {"Town A", "Town B", "All towns"} and set(table["rows"]) == {"all rows", "usual-high rows only"}
    pr = table[(table.metric == "pr_auc") & (table.scope == "All towns") & (table["rows"] == "all rows")]
    assert pr[(pr.method == "model") & (pr.against == "")].value.item() == pytest.approx(1)
    gap = pr[pr.against == "random"].iloc[0]
    assert gap.low > 0 and gap.low <= gap.value <= gap.high
    text = report(table, facts, {"upri": {}}, "SYNTHETIC", CALENDAR)
    assert "SYNTHETIC data" in text and "not a real capacity" in text and "vs se1_formula" in text
