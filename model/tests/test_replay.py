from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

from model import paths
from model.week_calendar import WeekCalendar
from model.replay import (case_panel, cluster_rule, covered, episodes, flags_before, gaps, onset_hits, queue, same_number, sequential,
                          team_queue)


def keys(draws, weeks, n, seed=1):
    return np.random.default_rng(seed).random((draws, weeks, n))


def visits_of(visited, draw, week):
    return sorted(np.flatnonzero(visited[draw, week]).tolist())


def test_sequential_covers_every_barangay_equally_over_all_starts():
    visited = sequential(7, 14, 3)
    assert (visited.sum(axis=2) == 3).all()
    assert len(set(visited.sum(axis=(0, 1)).tolist())) == 1  # every barangay the same number of times
    assert visits_of(visited, 0, 0) == [0, 1, 2] and visits_of(visited, 0, 2) == [0, 1, 6]  # round and round
    longest, never = gaps(visited)
    assert longest.max() == 3 and not never.any()  # ceil(7 / 3)


@pytest.mark.parametrize("skip", [0, 2, 4])
@pytest.mark.parametrize("reserve", [False, True])
def test_no_barangay_is_visited_again_within_the_skip(skip, reserve):
    score = np.random.default_rng(3).random((30, 20))
    visited = queue(score, keys(5, 30, 20), 3, skip, reserve)
    assert (visited.sum(axis=2) == 3).all()
    for lag in range(1, skip + 1):
        assert not (visited[:, lag:] & visited[:, :-lag]).any()


def test_queue_takes_the_highest_scores():
    score = np.array([[5.0, 4.0, 3.0, 2.0, 1.0]] * 3)
    visited = queue(score, keys(2, 3, 5), 2, 1)
    assert [visits_of(visited, 0, t) for t in range(3)] == [[0, 1], [2, 3], [0, 1]]


def test_reserved_slot_goes_to_the_longest_unvisited():
    score = np.array([[9.0, 8.0, 3.0, 2.0, 1.0]] * 4)
    visited = queue(score, keys(2, 4, 5), 2, 0, reserve=True)
    # one place by score (always 0); the other: never visited by score (1, 2, 3), then (4)
    assert [visits_of(visited, 0, t) for t in range(4)] == [[0, 1], [0, 2], [0, 3], [0, 4]]


def test_too_long_a_skip_is_refused():
    with pytest.raises(ValueError):
        queue(np.zeros((3, 4)), keys(1, 3, 4), 2, 4)


def test_waits_and_never_visited_by_hand():
    visited = np.zeros((1, 6, 2), dtype=bool)
    visited[0, [1, 4], 0] = True
    longest, never = gaps(visited)
    assert longest.tolist() == [[3, 7]] and never.tolist() == [[False, True]]


def test_onsets_and_positive_weeks_by_hand():
    visited = np.zeros((2, 10, 2), dtype=bool)
    visited[0, 3, 0] = True  # two weeks before the onset in week 5
    visited[1, 5, 0] = True  # only in the onset week
    onsets = [(0, 5, [1, 2, 3, 4, 5])]
    before, at = onset_hits(visited, onsets, 4)
    assert before.tolist() == [0.5] and at.tolist() == [0.5]
    assert onset_hits(visited, onsets, 1)[0].tolist() == [0.0]
    assert covered(visited, [(0, 5), (0, 9), (1, 5)], recent=4).tolist() == [1.0, 0.5, 0.0]  # week 9 reaches back to week 5


def test_the_cluster_rule_uses_the_two_latest_known_weeks_and_puroks_where_there_are_any():
    cases = np.zeros((6, 2))
    cases[2] = [3, 2]
    cases[3] = [0, 1]
    count, active, possible, total, by_count = cluster_rule(cases, {}, delay=1)
    # no purok anywhere: the total is never a cluster, only a possible one (and then only from 3 cases)
    assert not active.any() and not by_count.any() and not count.any()
    assert total[:, 1].tolist() == [0, 0, 0, 2, 3, 1]  # the weeks ending one week back
    assert possible[:, 0].tolist() == [False, False, False, True, True, False]
    assert possible[:, 1].tolist() == [False, False, False, False, True, False]
    # with the number of puroks registered and no purok in the file, only the pigeonhole count confirms:
    # 3 cases cannot fit one purok, but fit two (2 and 1)
    count, active, possible, _, by_count = cluster_rule(cases, {}, delay=1, registered={0: 1, 1: 2})
    assert active[:, 0].tolist() == [False, False, False, True, True, False] and by_count[:, 0].tolist() == active[:, 0].tolist()
    assert count[:, 0].tolist() == [0, 0, 0, 3, 3, 0]  # the barangay total: no purok is known to hold them
    assert not active[:, 1].any() and possible[:, 1].tolist() == [False, False, False, False, True, False]
    # three cases split over two puroks do not make a cluster
    puroks = {0: {"1": np.array([0, 0, 2, 0, 0, 0.0]), "2": np.array([0, 0, 1, 0, 0, 0.0])}}
    assert not cluster_rule(cases, puroks, delay=0)[1][:, 0].any()


def test_cases_without_a_purok_make_a_cluster_possible_never_confirmed():
    calendar = WeekCalendar.load(paths.WEEK_CALENDAR)
    start = calendar.index("2026-W01")
    code = "0500503001"
    weeks = [calendar.weeks[start + i].label for i in range(8)]
    totals = [2, 2, 0, 3, 3, 1, 1, 1]
    barangay_weeks = pd.DataFrame({"psgc": code, "week_label": weeks, "cases": totals})
    purok_weeks = pd.DataFrame(  # weeks 0, 4 and 6 have puroks, the others a total only
        {"psgc": code, "week_label": [weeks[0], weeks[0], weeks[4], weeks[6]], "purok": ["1", "2", "1", "2"], "cases": [1, 1, 3, 1]})
    data = SimpleNamespace(barangay_weeks=barangay_weeks, purok_weeks=purok_weeks)
    panel = case_panel(data, calendar, [code], delay=0, purok_counts={})
    at = slice(start, start + 8)
    # puroks reported since week 0, so a total is never counted for one: weeks 2 and 3 have none recorded
    assert panel["count"][at, 0].tolist() == [1, 1, 0, 0, 3, 3, 1, 1]
    assert panel["active"][at, 0].tolist() == [False, False, False, False, True, True, False, False]
    # week 1: 1 recorded plus 2 without a purok could be 3. Week 3: totals only, 3 cases. Week 7: 1 + 1 could not.
    assert panel["possible"][at, 0].tolist() == [False, True, False, True, False, False, False, False]
    # before any purok was reported, the same totals are only a possible cluster, never confirmed on the total
    later = SimpleNamespace(barangay_weeks=barangay_weeks, purok_weeks=purok_weeks[purok_weeks["week_label"] == weeks[0]].assign(week_label=weeks[6]))
    panel = case_panel(later, calendar, [code], delay=0, purok_counts={})
    assert not panel["active"][start + 1 : start + 5, 0].any()
    assert panel["possible"][start + 1 : start + 5, 0].tolist() == [True, False, True, True]
    assert panel["total"][start + 1, 0] == 4
    # with one registered purok, 3 or more cases cannot fit at 2 a purok: confirmed by count
    panel = case_panel(later, calendar, [code], delay=0, purok_counts={code: 1})
    assert panel["active"][start + 1 : start + 5, 0].tolist() == [True, False, True, True]
    assert panel["by_count"][start + 1 : start + 5, 0].tolist() == [True, False, True, True]
    assert not panel["possible"][start + 1 : start + 5, 0].any()


def _counting(last: int, before: int, registered: int | None, named: int = 1, recorded_two: bool = False):
    """One barangay that reported puroks in week 0, then `before` and `last` cases in weeks 3 and 4
    (week 3 as 2 cases in one purok when `recorded_two`)."""
    cases = np.array([[0.0], [0.0], [0.0], [float(2 if recorded_two else before)], [float(last)]])
    puroks = {0: {str(i): np.zeros(5) for i in range(named)}}
    has = np.array([True, False, False, recorded_two, False])
    if recorded_two:
        puroks[0]["0"][3] = 2
    out = cluster_rule(cases, puroks, 0, {0: has}, {0: registered} if registered else {})
    count, active, possible, total, by_count = (values[4, 0] for values in out)
    return int(count), bool(active), bool(possible), bool(by_count)


def test_counting_confirms_a_cluster_only_where_the_cases_cannot_fit_the_puroks():
    assert _counting(3, 4, registered=3) == (7, True, False, True)  # 7 cases, 3 puroks: one has 3 or more
    assert _counting(3, 3, registered=3) == (0, False, True, False)  # 6 fit, 2 in each
    assert _counting(5, 0, registered=3, recorded_two=True) == (7, True, False, True)  # 2 recorded, 5 more
    assert _counting(4, 0, registered=3, recorded_two=True) == (2, False, True, False)
    assert _counting(3, 4, registered=None) == (0, False, True, False)  # number of puroks unknown
    assert _counting(3, 4, registered=3, named=4) == (0, False, True, False)  # the count is wrong
    assert _counting(3, 0, registered=1) == (3, True, False, True)


def test_episodes_are_unbroken_runs():
    active = np.array([[1, 0], [1, 1], [0, 1], [1, 0]], dtype=bool)
    spans = episodes(active, np.array([True, False]))
    assert spans == [(0, 0, 1, True), (0, 3, 3, False), (1, 1, 2, False)]


def test_the_team_visits_each_cluster_once_up_to_the_ceiling():
    active = np.array([[1, 1, 1], [1, 1, 1], [0, 0, 1]], dtype=bool)
    spans = episodes(active, np.zeros(3, dtype=bool))
    score = np.array([[3.0, 2.0, 1.0]] * 3)
    run = team_queue(active, spans, score, np.zeros((3, 3)), 1)
    assert run["picks"] == [[0], [1], [2]] and run["waiting"].tolist() == [3, 2, 1]
    assert run["day"].tolist() == [0, 7, 14]
    run = team_queue(active, spans, score, np.zeros((3, 3)), 5)
    assert run["picks"] == [[0, 1, 2], [], []] and run["day"].tolist() == [0, 1, 2]


def test_a_baseline_gets_the_same_number_each_week():
    score = np.array([[1.0, 3.0, 2.0], [3.0, 1.0, 2.0]])
    visited = same_number(score, keys(4, 2, 3), np.array([2, 0]))
    assert (visited[:, 0] == [False, True, True]).all() and not visited[:, 1].any()


def test_flags_before_a_cluster_and_their_lead():
    model = np.zeros((10, 1))
    model[[3, 5], 0] = 0.5
    active = np.zeros((10, 1), dtype=bool)
    active[6:8] = True
    data = {"model": model, "active": active, "active_before": np.array([False])}
    assert flags_before(data, 0.1).tolist() == [1, 1, 3, 8, 2]
