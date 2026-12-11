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
    onsets, censored = rm.find_onsets(labels, evaluated, lookback=8)
    # week 3 is before testing; 13 continues the run begun at 12; 15 may look back only to week 14
    assert [(o, w[0]) for _, o, w in onsets] == [(15, 14), (25, 17)] and censored == 1  # 12 would need week 4
    assert rm.find_onsets(labels, {("a", w) for w in range(30)}, lookback=2)[1] == 0


def test_caught_before_at_onset_and_missed():
    onsets = [("a", 10, [8, 9, 10]), ("b", 10, [8, 9, 10]), ("c", 10, [8, 9, 10])]
    top = {("a", 8), ("a", 9), ("b", 10), ("c", 7)}
    before, at, lead = rm.onset_results([top], onsets)
    assert before.tolist() == [[1, 0, 0]] and at.tolist() == [[0, 1, 0]] and lead[0, 0] == 2 and math.isnan(lead[0, 1])


def run_upri(counts):
    state, states = baselines.Alarm(), []
    for week in range(1, len(counts) + 1):
        state = baselines.upri_step(state, np.array(counts[:week], dtype=float))
        states.append(state)
    return states


def test_upri_layout_and_activation_freezes_the_long_term_mean():
    states = run_upri([1.0] * 32 + [3.0] * 3)
    assert states[30].ratio is None and states[31].ratio == 1 and not states[31].on  # 32 weeks needed
    # week 33: recent (1+1+1+3)/4 = 1.5 over a long-term mean of 1: on, and the mean is frozen at 1
    assert states[32].on and states[32].ratio == 1.5 and states[32].frozen == 1
    assert states[34].frozen == 1 and states[34].ratio == 2.5
    # the guard: the 2 weeks between the windows do not count
    assert run_upri([1.0] * 26 + [9.0] * 2 + [2.0] * 4)[-1].ratio == 2


def test_upri_releases_the_mean_only_after_8_off_weeks_in_a_row():
    # on at week 33, then quiet: recent falls below 0.73 and stays there
    states = run_upri([1.0] * 32 + [5.0] + [0.0] * 20)
    first_off = next(i for i in range(33, len(states)) if not states[i].on)
    assert states[first_off].off_weeks == 1 and states[first_off].frozen == 1
    assert states[first_off + 6].frozen == 1 and states[first_off + 6].off_weeks == 7
    assert states[first_off + 7].frozen is None and not states[first_off + 7].on
    # a new rise inside the 8 weeks keeps the frozen value and resets the count
    again = run_upri([1.0] * 32 + [5.0] + [0.0] * 6 + [8.0])
    assert not again[-2].on and again[-2].frozen == 1 and again[-1].on and again[-1].frozen == 1 and again[-1].off_weeks == 0


def test_upri_undefined_ratio_stays_off_and_the_ranking_order():
    zero = run_upri([0.0] * 31 + [4.0])[-1]
    assert zero.ratio is None and not zero.on and zero.recent == 1
    assert baselines.upri_case(zero, 32) == "undefined_ratio" and baselines.upri_case(zero, 20) == "short_history"
    A = baselines.Alarm
    order = [A(on=True, recent=5), A(on=True, recent=1), A(recent=9), A(recent=2, ratio=1.2), A()]
    scores = [baselines.upri_score(a) for a in order]
    assert scores == sorted(scores, reverse=True) and len(set(scores)) == 5


def test_onset_rows_keep_the_start_of_a_run_and_drop_the_rest():
    labels = pd.DataFrame({"psgc": "a", "origin": range(12), "y": [1, 0, 0, 0, 0, 1, 1, 1, 0, 1, 0, 0]})
    out = rm.onset_rows(labels).set_index("origin")
    # week 0 is a run already under way; 5 and 9 are onsets; 9 may reach back only to 8
    assert [o for o in range(12) if not out.keep[o]] == [0, 6, 7]
    assert [o for o in range(12) if out.relevant[o] == 1] == [3, 4, 5, 8, 9]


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


def test_the_list_lengths_are_the_same_for_every_town():
    expected = {3: "headline list length", 4: "list length", 5: "list length"}
    assert town_ks(TOWNS[0]) == town_ks(TOWNS[1]) == expected  # whatever the team's visit ceiling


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
    assert "SYNTHETIC data" in text and "headline list length" in text and "vs se1_formula" in text
    assert "onset rows" in text and "8-week look-back" in text and "Pelitro" in text
    assert {"onsets_caught_share_w4", "onsets_caught_share_w2", "onsets_caught_share_w8", "onset_rows_pr_auc"} <= set(table.metric)
