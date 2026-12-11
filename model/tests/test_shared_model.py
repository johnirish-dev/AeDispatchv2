"""The committed SYNTHETIC model file and the fixtures Stage 9 will check the app against."""

import json
import math

import numpy as np
import pandas as pd
import pytest

from model import paths
from model.export import file_sha256, final_model, load_model, predict, prediction_fixture
from model.features import DEFAULT_FEATURES, build_dataset
from model.registry import Barangay
from model.run_model import CaseFile, case_files, input_files, prepare, synthetic_case_file, town_delays
from model.spatial import Adjacency
from model.splits import SplitSettings
from model.tests.fixtures import SHARED
from model.cases import load_weekly_counts
from model.names import TownNames
from model.towns import Town
from model.week_calendar import WeekCalendar

MODEL_FILE = paths.MODELS_DIR / "SYNTHETIC_model.json"


def test_the_hand_worked_feature_case(tmp_path):
    case = json.loads((SHARED / "model_features_case.json").read_text(encoding="utf-8"))
    calendar = WeekCalendar.load(paths.WEEK_CALENDAR)
    start, town = calendar.index(case["first_week"]), "0500503000"
    everyone = [case["barangay"], *case["neighbours"]]
    registry = [Barangay(f"050050300{i + 1}", f"Place {i}", 13.1, 123.7, b["area_km2"], "t", b["population"], 2020, "t", town, "T") for i, b in enumerate(everyone)]
    path = tmp_path / "cases.csv"
    lines = ["week,barangay,cases"]
    for i, b in enumerate(everyone):
        lines += [f"{calendar.weeks[start + w].label},Place {i},{n}" for w, n in enumerate(b["weekly_cases"])]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    data = load_weekly_counts(
        path, registry=registry, names=TownNames(registry), calendar=calendar, data_label="SYNTHETIC",
        town_list=[Town(town, "T", (), len(everyone), 1, "", "", "", None)], reporting_delay_weeks=case["reporting_delay_weeks"],
    )
    weather = pd.DataFrame({
        "week_label": [calendar.weeks[start + w].label for w in range(12)],
        "precip_total_mm": case["weekly_rain_mm"], "tmean_c": case["weekly_mean_temperature_c"],
        "available_week": [calendar.weeks[start + w + case["weather_delay_weeks"]].label for w in range(12)],
    })
    codes = [b.psgc for b in registry]
    adjacency = Adjacency(codes, [{"psgc_a": codes[0], "psgc_b": c, "gap_m": 0, "shared_edge_m": 1, "kind": "edge", "basis": "t"} for c in codes[1:]])
    rows = build_dataset(data, registry=registry, adjacency=adjacency, weather={town: weather}, calendar=calendar).rows
    row = rows[(rows.psgc == codes[0]) & (rows.origin_week == case["decision_week"])].iloc[0]
    assert set(case["expected"]) == set(DEFAULT_FEATURES)
    for name, value in case["expected"].items():
        assert row[name] == pytest.approx(value, abs=1e-9), name


def test_the_model_file_is_labelled_synthetic_and_matches_its_inputs():
    document = load_model(MODEL_FILE)
    assert document["data_label"] == "SYNTHETIC" and "not findings" in document["note"]
    cuts = document["cut_offs"]
    assert cuts["status"] == "PROVISIONAL" and 0 < cuts["moderate"] < cuts["elevated"] < cuts["high"] < 1
    assert document["features"] == list(DEFAULT_FEATURES) and not document["town_indicator"]
    for name, path in input_files(synthetic_case_file()).items():
        assert document["inputs_sha256"][name] == file_sha256(path), f"{name} changed: rerun python -m model.run_model"


def test_the_prediction_fixture_matches_the_model_file_by_plain_arithmetic():
    document = load_model(MODEL_FILE)
    fixture = json.loads((SHARED / "model_predict.json").read_text(encoding="utf-8"))
    again = prediction_fixture(document)
    assert [c["name"] for c in fixture["cases"]] == [c["name"] for c in again["cases"]] and len(fixture["cases"]) == 4
    for stored, fresh in zip(fixture["cases"], again["cases"]):
        assert stored["values"] == pytest.approx(fresh["values"]) and stored["probability"] == pytest.approx(fresh["probability"], rel=1e-9)
    for case in fixture["cases"]:
        z = document["intercept"] + sum(
            c * (case["values"][n] - m) / s for n, m, s, c in zip(document["features"], document["mean"], document["scale"], document["coefficients"])
        )
        assert case["probability"] == pytest.approx(1 / (1 + math.exp(-z)), abs=1e-12)
        assert predict(document, case["values"]) == pytest.approx(case["probability"], abs=1e-12)


def test_training_again_gives_the_committed_numbers():
    committed = load_model(MODEL_FILE)
    dataset, _, _, _ = prepare(synthetic_case_file(), "SYNTHETIC")
    model, train = final_model(dataset, SplitSettings())
    np.testing.assert_allclose(model.coefficients, committed["coefficients"], atol=1e-6)
    np.testing.assert_allclose(model.mean, committed["mean"], atol=1e-9)
    np.testing.assert_allclose(model.scale, committed["scale"], atol=1e-9)
    assert model.intercept == pytest.approx(committed["intercept"], abs=1e-6) and model.c == committed["regularisation_c"]
    for town, info in committed["towns"].items():
        mine = train[train.town_psgc == town]
        assert (len(mine), int(mine.y.sum())) == (info["rows"], info["positives"])


def test_two_files_keep_each_towns_own_delay_and_dates(tmp_path):
    """Two health offices, two files: different delays and different end weeks."""
    cases = pd.read_csv(synthetic_case_file(), dtype=str, keep_default_na=False)
    first = tmp_path / "a.csv"
    second = tmp_path / "b.csv"
    cases[(cases.municipality == "Daraga") & cases.week.between("2024-W01", "2025-W10")].to_csv(first, index=False)
    cases[(cases.municipality == "City of Legazpi") & cases.week.between("2024-W01", "2024-W50")].drop(columns="municipality").to_csv(second, index=False)
    files = case_files([str(first), str(second)], [2, 3], ["0500503000", "0500506000"], None)
    assert files == [CaseFile(first, 2, ["0500503000"]), CaseFile(second, 3, ["0500506000"])]
    dataset, data, _, calendar = prepare(files, "SYNTHETIC")
    assert town_delays(data, calendar) == {"0500503000": 2, "0500506000": 3}
    last = dataset.rows.groupby("town_psgc").origin_week.max().to_dict()
    assert last == {"0500503000": "2025-W10", "0500506000": "2024-W50"}
    assert set(input_files([first, second])) >= {"cases_1", "cases_2"}


def test_the_repeated_options_must_match_the_files():
    assert [f.delay for f in case_files(["a", "b"], [3], None, None)] == [3, 3]
    with pytest.raises(ValueError, match="--delay was given"):
        case_files(["a", "b", "c"], [1, 2], None, None)
    with pytest.raises(ValueError, match="--town was given"):
        case_files(["a", "b"], None, ["0500503000"], None)
