"""Features, labels and, above all, that nothing from after the decision week gets in."""

import math

import numpy as np
import pandas as pd
import pytest

from model.features import DEFAULT_FEATURES, FeatureError, Settings
from model.tests.model_fixtures import (
    ADJACENCY, CALENDAR, D, L, REGISTRY, START, case_counts, dataset, load_town, two_towns, weather_both,
)

INFO = {b.psgc: b for b in REGISTRY}


# ---- a deliberately simple second implementation (the oracle) --------------------------------------

def oracle_row(data, weather, code, origin):
    """Cut every table to what is known at `origin` first, then compute with plain pandas."""
    idx = CALENDAR.index
    cases = data.barangay_weeks.assign(w=[idx(x) for x in data.barangay_weeks.week_label],
                                       a=[idx(x) for x in data.barangay_weeks.available_week])
    known = cases[cases.a <= origin]
    town = INFO[code].town_psgc

    def series(c):
        return known[known.psgc == c].sort_values("w").cases.tolist()

    own = series(code)
    people = INFO[code].population
    neighbours = [n for n in ADJACENCY.neighbours(code)
                  if len(series(n)) >= 4 and ((cases.psgc == n) & (cases.w == origin)).any()]
    wx = weather[town]
    wx = wx[[idx(a) <= origin for a in wx.available_week]]
    day = CALENDAR.weeks[origin + 1].start.timetuple().tm_yday
    return {
        "cases_latest": own[-1],
        "rate_4w": sum(own[-4:]) / people * 1000,
        "change_4w": (sum(own[-4:]) - sum(own[-8:-4])) / people * 1000,
        "neighbour_rate_4w": sum(sum(series(n)[-4:]) for n in neighbours) / sum(INFO[n].population for n in neighbours) * 1000,
        "season_sin": math.sin(2 * math.pi * day / 365.25),
        "season_cos": math.cos(2 * math.pi * day / 365.25),
        "rain_1_4": wx.precip_total_mm.iloc[-4:].mean(),
        "rain_5_8": wx.precip_total_mm.iloc[-8:-4].mean(),
        "temp_1_4": wx.tmean_c.iloc[-4:].mean(),
        "temp_5_8": wx.tmean_c.iloc[-8:-4].mean(),
        "log_population": math.log(people),
        "log_density": math.log(people / INFO[code].area_km2),
    }, len(neighbours)


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    data = two_towns(tmp_path_factory.mktemp("towns"))
    return data, weather_both(), dataset(data)


def test_the_builder_agrees_with_the_simple_oracle_in_both_towns(built):
    data, weather, ds = built
    sample = ds.rows.sample(120, random_state=5)
    assert set(sample.town_psgc) == {D, L}
    for row in sample.itertuples(index=False):
        expected, neighbours = oracle_row(data, weather, row.psgc, row.origin)
        for name in DEFAULT_FEATURES:
            assert getattr(row, name) == pytest.approx(expected[name], abs=1e-12), (row.psgc, row.origin_week, name)
        assert row.neighbour_count == neighbours


def test_each_town_has_rows_only_where_it_has_data(built):
    _, _, ds = built
    ranges = ds.rows.groupby("town_psgc").origin.agg(["min", "max"])
    assert ranges.loc[D, "max"] == START + 129 and ranges.loc[L, "min"] >= START + 20 and ranges.loc[L, "max"] == START + 149


def test_a_neighbour_in_a_town_without_data_contributes_nothing(tmp_path):
    alone = load_town(tmp_path, D, case_counts(D, START, 100, 1), delay=2, name="d.csv")
    rows = dataset(alone).rows
    border = rows[rows.psgc == "0500503003"]  # neighbours: ...002 (town A) and 6001 (town B, no data)
    assert set(border.neighbour_count) == {1}
    assert set(rows.town_psgc) == {D}


# ---- perturbation: change what is not yet known; the features must not move --------------------------

def features_at(data, origin, weather=None):
    rows = dataset(data, weather).rows
    return rows[rows.origin == origin].set_index("psgc")[list(DEFAULT_FEATURES)]


def changed(tmp_path, cells_d=(), cells_l=()):
    d, l = case_counts(D, START, 130, 1), case_counts(L, START + 20, 130, 2)
    for counts, cells in ((d, cells_d), (l, cells_l)):
        for cell in cells:
            counts[cell] += 50
    return two_towns(tmp_path, d, l)


ORIGIN = START + 100
TOWN_A, BORDER_B = "0500503003", "0500506001"


@pytest.mark.parametrize("where, offset", [
    ("own, last week not yet known", -1), ("own, the decision week itself", 0),
    ("own, first target week", 1), ("own, second target week", 2), ("own, far future", 20),
])
def test_own_cases_not_yet_known_change_nothing(tmp_path, built, where, offset):
    before = features_at(built[0], ORIGIN)
    after = features_at(changed(tmp_path, cells_d=[(TOWN_A, ORIGIN + offset)]), ORIGIN)
    pd.testing.assert_frame_equal(before, after)


def test_the_last_known_week_does_change_the_features(tmp_path, built):
    before = features_at(built[0], ORIGIN)
    after = features_at(changed(tmp_path, cells_d=[(TOWN_A, ORIGIN - 2)]), ORIGIN)  # delay 2: this one is known
    assert after.loc[TOWN_A, "cases_latest"] == before.loc[TOWN_A, "cases_latest"] + 50


def test_a_cross_border_neighbour_follows_its_own_towns_delay(tmp_path, built):
    before = features_at(built[0], ORIGIN)
    # town B has a 3-week delay: its week o-2 is not known yet, although town A's week o-2 is
    unknown = features_at(changed(tmp_path, cells_l=[(BORDER_B, ORIGIN - 2), (BORDER_B, ORIGIN - 1), (BORDER_B, ORIGIN)]), ORIGIN)
    pd.testing.assert_series_equal(before.loc[TOWN_A], unknown.loc[TOWN_A])
    known = features_at(changed(tmp_path, cells_l=[(BORDER_B, ORIGIN - 3)]), ORIGIN)
    assert known.loc[TOWN_A, "neighbour_rate_4w"] > before.loc[TOWN_A, "neighbour_rate_4w"]


@pytest.mark.parametrize("offset", [0, 1, 2, 10])
def test_weather_not_yet_known_changes_nothing(built, offset):
    data, weather, _ = built
    altered = {town: table.copy() for town, table in weather.items()}
    for table in altered.values():
        hit = table.week_label == CALENDAR.weeks[ORIGIN + offset].label
        table.loc[hit, ["precip_total_mm", "tmean_c"]] += 500
    pd.testing.assert_frame_equal(features_at(data, ORIGIN, weather), features_at(data, ORIGIN, altered))


def test_cutting_the_data_at_the_decision_week_gives_the_same_features(tmp_path, built):
    cut_d = {k: v for k, v in case_counts(D, START, 130, 1).items() if k[1] <= ORIGIN}
    cut_l = {k: v for k, v in case_counts(L, START + 20, 130, 2).items() if k[1] <= ORIGIN}
    pd.testing.assert_frame_equal(features_at(built[0], ORIGIN), features_at(two_towns(tmp_path, cut_d, cut_l), ORIGIN))


def test_stale_weather_is_not_reused(built):
    data, weather, _ = built
    short = {town: table[[CALENDAR.index(w) <= ORIGIN - 3 for w in table.week_label]] for town, table in weather.items()}
    rows = dataset(data, short).rows
    assert (rows.origin <= ORIGIN - 2).all()


@pytest.mark.parametrize("delay", [0, 1, 2, 3])
def test_every_reporting_delay_is_respected(tmp_path, delay):
    counts = case_counts(D, START, 100, 3)
    rows = dataset(load_town(tmp_path, D, counts, delay=delay, name="d.csv")).rows
    row = rows[(rows.psgc == "0500503001") & (rows.origin == START + 80)].iloc[0]
    assert row.cases_latest == counts[("0500503001", START + 80 - delay)]


# ---- labels -------------------------------------------------------------------------------------------

def test_the_label_by_hand(tmp_path):
    counts = {(b.psgc, w): 0 for w in range(START, START + 70) for b in REGISTRY if b.town_psgc == D}
    code = "0500503001"
    counts[(code, START + 61)] = 2
    counts[(code, START + 62)] = 1  # 3 cases in weeks 61 and 62
    counts[(code, START + 65)] = 1
    counts[(code, START + 66)] = 1  # only 2 cases
    rows = dataset(load_town(tmp_path, D, counts, delay=2, name="d.csv")).rows
    own = rows[rows.psgc == code].set_index("origin")
    assert own.loc[START + 60, "y"] == 1 and own.loc[START + 60, "threshold"] == 0  # at least 3, and above a usual high of 0
    assert own.loc[START + 64, "y"] == 0  # below the floor of 3
    assert own.loc[START + 60, "label_known"] == START + 64  # week 62 is known 2 weeks later
    assert math.isnan(own.loc[START + 68, "y"]) and math.isnan(own.loc[START + 69, "y"])  # target past the data: unknown, not 0


def test_the_usual_high_uses_only_past_known_weeks(tmp_path):
    counts = {(b.psgc, w): 4 for w in range(START, START + 100) for b in REGISTRY if b.town_psgc == D}
    code = "0500503001"
    for w in range(START + 79, START + 100):
        counts[(code, w)] = 40  # later weeks are far higher
    rows = dataset(load_town(tmp_path, D, counts, delay=2, name="d.csv")).rows
    own = rows[rows.psgc == code].set_index("origin")
    assert own.loc[START + 80, "threshold"] == 8  # two-week totals of the known weeks, all 4 + 4
    assert own.loc[START + 78, "y"] == 1  # weeks 79 and 80 hold 80 cases
    assert own.loc[START + 70, "y"] == 0  # 8 is not above the usual high of 8


def test_no_label_without_a_year_of_history(tmp_path):
    data = load_town(tmp_path, D, case_counts(D, START, 100, 1), delay=2, name="d.csv")
    rows = dataset(data, settings=Settings(label_short_history_floor=None)).rows
    early = rows[rows.origin < START + 52 + 1]  # at week o only o-1 weeks are known with a 2-week delay
    assert early.y.isna().all() and set(early.label_rule) == {""}
    assert rows[rows.origin == START + 53].y.notna().all()


def test_under_a_year_of_history_the_fallback_label_is_used_and_marked(tmp_path):
    counts = {(b.psgc, w): 0 for w in range(START, START + 100) for b in REGISTRY if b.town_psgc == D}
    code = "0500503001"
    counts[(code, START + 21)] = 2
    counts[(code, START + 22)] = 1  # 3 cases in weeks 21 and 22
    counts[(code, START + 31)] = 2  # only 2 cases in weeks 31 and 32
    data = load_town(tmp_path, D, counts, delay=2, name="d.csv")
    own = dataset(data).rows
    own = own[own.psgc == code].set_index("origin")
    assert own.loc[START + 20, "y"] == 1 and own.loc[START + 30, "y"] == 0
    assert own.loc[START + 20, "label_rule"] == "short_history_floor" and math.isnan(own.loc[START + 20, "threshold"])
    assert own.loc[START + 20, "label_known"] == START + 24  # known when the counts are, as under the other rule
    # at week o the weeks up to o-2 are known, o-1 of them: the rule changes when that reaches 52
    assert own.loc[START + 52, "label_rule"] == "short_history_floor"
    assert own.loc[START + 53, "label_rule"] == "usual_high" and own.loc[START + 53, "label_known"] == START + 57
    assert own.loc[START + 99, "label_rule"] == "" and math.isnan(own.loc[START + 99, "y"])  # target past the data
    higher = dataset(data, settings=Settings(label_short_history_floor=4)).rows
    assert higher[(higher.psgc == code) & (higher.origin == START + 20)].y.item() == 0
    with pytest.raises(FeatureError):
        Settings(label_short_history_floor=0)


def test_the_purok_label_needs_purok_rows_for_every_barangay(tmp_path):
    data = load_town(tmp_path, D, case_counts(D, START, 100, 1), delay=2, name="d.csv")
    with pytest.raises(FeatureError, match="needs purok rows for every barangay"):
        dataset(data, settings=Settings(label="purok"))
    with_puroks = load_town(tmp_path, D, case_counts(D, START, 100, 1), delay=2, name="p.csv", puroks=True)
    rows = dataset(with_puroks, settings=Settings(label="purok")).rows.dropna(subset=["y"])
    counts = case_counts(D, START, 100, 1)
    first = rows.iloc[0]
    assert first.y == float(counts[(first.psgc, first.origin + 1)] + counts[(first.psgc, first.origin + 2)] >= 3)


def test_the_purok_label_refuses_the_synthetic_file():
    from model.run_model import prepare, synthetic_case_file

    with pytest.raises(FeatureError, match="needs purok rows for every barangay"):
        prepare(synthetic_case_file(), "SYNTHETIC", settings=Settings(label="purok"))


# ---- settings and the weather source ----------------------------------------------------------------

def test_the_feature_list_and_the_town_indicator_are_settings(built):
    data = built[0]
    assert dataset(data, settings=Settings(features=("rate_4w", "season_sin"))).features == ["rate_4w", "season_sin"]
    with_town = dataset(data, settings=Settings(town_indicator=True))
    assert with_town.features[-1] == f"town_{L}" and not Settings().town_indicator
    assert set(with_town.rows[with_town.rows.town_psgc == L][f"town_{L}"]) == {1.0}
    assert set(with_town.rows[with_town.rows.town_psgc == D][f"town_{L}"]) == {0.0}
    with pytest.raises(FeatureError):
        Settings(features=("tomorrow_cases",))


def test_the_weather_is_each_towns_stored_two_cell_series():
    from model.run_model import prepare, synthetic_case_file
    from model.weather import StoredMunicipalWeather, weekly_weather

    ds, _, _, calendar = prepare(synthetic_case_file(), "SYNTHETIC", settings=Settings(features=("rain_1_4",)))
    row = ds.rows[ds.rows.origin_week == "2025-W30"].iloc[0]
    weekly = weekly_weather(StoredMunicipalWeather(row.town_psgc).daily(), calendar).set_index("week_label")
    assert row.rain_1_4 == pytest.approx(weekly.loc[["2025-W26", "2025-W27", "2025-W28", "2025-W29"], "precip_total_mm"].mean())


def test_a_town_without_weather_is_an_error(built):
    with pytest.raises(FeatureError, match="no weekly weather"):
        dataset(built[0], {D: weather_both()[D]})
