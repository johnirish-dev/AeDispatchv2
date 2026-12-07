"""Walk-forward folds, fitting inside training rows only, calibration, and the exported file."""

import json

import numpy as np
import pandas as pd
import pytest

from model import paths
from model.export import file_sha256, load_model, model_document, output_dirs, predict, scores_table, write_model
from model.splits import SplitSettings, inner_folds, training_rows, usable_rows, walk_forward
from model.tests.model_fixtures import CALENDAR, D, L, TOWNS, dataset, two_towns
from model.train import C_GRID, fit_logistic, grid_edge, run_walk_forward, sigmoid

SETTINGS = SplitSettings(min_train_weeks=30, refit_weeks=4, min_train_positives=10)


@pytest.fixture(scope="module")
def ds(tmp_path_factory):
    return dataset(two_towns(tmp_path_factory.mktemp("train")))


# ---- the folds -------------------------------------------------------------------------------------

def test_no_training_label_was_unknown_when_its_fold_began(ds):
    rows = ds.rows
    folds = walk_forward(rows, SETTINGS)
    assert folds
    for fold in folds:
        train, test = rows.iloc[fold.train], rows.iloc[fold.test]
        assert (train.label_known <= fold.start).all()
        assert (test.origin >= fold.start).all() and (test.origin < fold.end).all()
        assert train.origin.max() < test.origin.min()
        # the inner folds purge in the same way
        for fit, validate in inner_folds(train.reset_index(drop=True), SETTINGS):
            inner = train.reset_index(drop=True)
            assert (inner.iloc[fit].label_known <= inner.iloc[validate].origin.min()).all()


def test_the_purge_uses_each_towns_delay(ds):
    at = ds.rows.origin.max() - 10
    train = ds.rows.iloc[training_rows(ds.rows, at)]
    latest = train.groupby("town_psgc").origin.max()
    assert latest[D] <= at - 4  # target two weeks ahead, known two weeks after that
    assert latest[L] <= at - 5  # three-week delay


def test_the_first_fold_waits_for_enough_training_weeks_and_skips_are_recorded(ds):
    folds = walk_forward(ds.rows, SETTINGS)
    assert ds.rows.iloc[folds[0].train].origin.nunique() >= 30
    strict = walk_forward(ds.rows, SplitSettings(min_train_weeks=30, min_train_positives=10**6))
    assert strict and all("positive training rows" in f.skipped for f in strict)
    assert walk_forward(ds.rows, SplitSettings(min_train_weeks=10**4)) == []


def test_the_holdout_is_a_setting_and_is_never_used(ds):
    assert SplitSettings().holdout_weeks == 0 and SplitSettings().min_train_weeks == 52 and SplitSettings().min_train_positives == 50
    kept = usable_rows(ds.rows, SplitSettings(holdout_weeks=20))
    assert kept.origin.max() == ds.rows.origin.max() - 20


def test_a_week_is_tested_only_for_towns_with_data(ds):
    result = run_walk_forward(ds.rows, ds.features, SETTINGS, boosting=False, c_grid=(0.1,))
    last_a = ds.rows[ds.rows.town_psgc == D].origin.max()
    after = result.predictions[result.predictions.origin > last_a]
    assert len(after) and set(after.town_psgc) == {L}
    assert set(result.report.town_psgc) == {D, L}
    assert {"train_rows", "train_positives", "test_rows", "test_positives", "skipped"} <= set(result.report.columns)


# ---- fitting stays inside the training rows --------------------------------------------------------

def test_changing_test_rows_changes_nothing_that_was_learned(ds):
    fold = walk_forward(ds.rows, SETTINGS)[2]
    train = ds.rows.iloc[fold.train]
    model = fit_logistic(train, ds.features, SETTINGS)
    altered = ds.rows.copy()
    later = altered.origin >= fold.start
    altered.loc[later, ds.features] = altered.loc[later, ds.features] * 100 + 5
    altered.loc[later, "y"] = 1.0
    again = fit_logistic(altered.iloc[fold.train], ds.features, SETTINGS)
    np.testing.assert_array_equal(model.mean, again.mean)
    np.testing.assert_array_equal(model.coefficients, again.coefficients)
    assert (model.intercept, model.c, model.calibration_a, model.calibration_b) == (again.intercept, again.c, again.calibration_a, again.calibration_b)


def test_calibration_uses_out_of_fold_scores_and_folds_into_the_coefficients(ds):
    train = ds.rows.iloc[training_rows(ds.rows, ds.rows.origin.max())]
    model = fit_logistic(train, ds.features, SETTINGS)
    x = train[ds.features].to_numpy(float)
    z = (x - model.mean) / model.scale
    raw = z @ model.raw_coefficients + model.raw_intercept
    np.testing.assert_allclose(model.probability(x), sigmoid(model.calibration_a * raw + model.calibration_b), atol=1e-12)
    if not model.calibration_note:
        # balanced weighting inflates probabilities; calibration brings the average near the share of positives
        assert abs(model.probability(x).mean() - train.y.mean()) < abs(sigmoid(raw).mean() - train.y.mean())


def test_too_few_positives_to_calibrate_is_recorded_not_hidden(ds):
    train = ds.rows.iloc[training_rows(ds.rows, ds.rows.origin.max())].copy()
    train["y"] = 0.0
    train.iloc[-3:, train.columns.get_loc("y")] = 1.0
    model = fit_logistic(train, ds.features, SETTINGS)
    assert model.calibration_note.startswith("not calibrated") and (model.calibration_a, model.calibration_b) == (1.0, 0.0)


def test_a_constant_feature_is_scaled_by_one_and_listed(ds):
    train = ds.rows.iloc[training_rows(ds.rows, ds.rows.origin.max())].copy()
    train["season_sin"] = 0.5
    model = fit_logistic(train, ds.features, SETTINGS, c_grid=(0.1,))
    assert model.constant_features == ["season_sin"] and model.scale[ds.features.index("season_sin")] == 1.0


def test_the_same_inputs_give_the_same_model_and_the_same_benchmark(ds):
    a = run_walk_forward(ds.rows, ds.features, SplitSettings(min_train_weeks=80, refit_weeks=20, min_train_positives=10), c_grid=(0.1,))
    b = run_walk_forward(ds.rows, ds.features, SplitSettings(min_train_weeks=80, refit_weeks=20, min_train_positives=10), c_grid=(0.1,))
    pd.testing.assert_frame_equal(a.predictions, b.predictions)
    assert a.predictions.p_boosting.between(0, 1).all()


# ---- the exported file and the tables ---------------------------------------------------------------

def document_for(ds, tmp_path):
    train = ds.rows.iloc[training_rows(ds.rows, ds.rows.origin.max())]
    model = fit_logistic(train, ds.features, SETTINGS)
    inputs = {"barangays.csv": paths.BARANGAYS}
    doc = model_document(model, train, ds, SETTINGS, data_label="SYNTHETIC", delays={D: 2, L: 3}, inputs=inputs, towns=TOWNS, calendar=CALENDAR)
    path = tmp_path / "model.json"
    write_model(doc, path)
    return model, train, load_model(path)


def test_the_file_reproduces_the_model_exactly(ds, tmp_path):
    model, train, doc = document_for(ds, tmp_path)
    expected = model.probability(train[ds.features].to_numpy(float))
    got = [predict(doc, row) for row in train[ds.features].head(200).to_dict("records")]
    np.testing.assert_allclose(got, expected[:200], atol=1e-12)
    # and equals scikit-learn's own probability on the scores the model was calibrated on
    from sklearn.linear_model import LogisticRegression

    x = (train[ds.features].to_numpy(float) - model.mean) / model.scale
    twin = LogisticRegression(C=model.c, class_weight="balanced", max_iter=2000, tol=1e-8).fit(x, train.y)
    np.testing.assert_allclose(sigmoid(model.calibration_a * twin.decision_function(x) + model.calibration_b), expected, atol=1e-9)


def test_the_file_says_how_it_was_made(ds, tmp_path):
    _, _, doc = document_for(ds, tmp_path)
    assert doc["data_label"] == "SYNTHETIC" and "not findings" in doc["note"] and doc["cut_offs"] is None
    assert doc["towns"][D]["reporting_delay_weeks"] == 2 and doc["towns"][L]["reporting_delay_weeks"] == 3
    assert doc["split_settings"]["min_train_weeks"] == 30 and doc["split_settings"]["holdout_weeks"] == 0
    assert doc["label"]["label_floor"] == 3 and doc["inputs_sha256"]["barangays.csv"] == file_sha256(paths.BARANGAYS)
    assert set(doc["versions"]) == {"python", "numpy", "pandas", "scikit-learn"}
    assert "date" not in json.dumps(doc).lower().replace("update", "")


def test_a_damaged_model_file_is_refused(ds, tmp_path):
    _, _, doc = document_for(ds, tmp_path)
    doc["coefficients"] = doc["coefficients"][:-1]
    (tmp_path / "bad.json").write_text(json.dumps(doc), encoding="utf-8")
    with pytest.raises(ValueError, match="must match"):
        load_model(tmp_path / "bad.json")


def test_scores_rank_within_each_town_and_mark_a_top_only_where_capacity_is_set():
    predictions = pd.DataFrame({
        "psgc": ["a", "b", "c", "x", "y"], "town_psgc": [D, D, D, L, L], "origin": [1] * 5, "origin_week": ["w"] * 5,
        "p_logistic": [0.1, 0.9, 0.5, 0.3, 0.8],
    })
    table = scores_table(predictions, TOWNS, "SYNTHETIC").set_index("psgc")
    assert table.loc[["b", "c", "a"], "rank_in_town"].tolist() == [1, 2, 3]
    assert table.loc[["y", "x"], "rank_in_town"].tolist() == [1, 2]
    assert table.loc[["b", "c", "a"], "top"].tolist() == ["1", "0", "0"]  # Town A: capacity 1
    assert table.loc[["y", "x"], "top"].tolist() == ["", ""]  # Town B: capacity unknown
    assert set(table.data_label) == {"SYNTHETIC"}


def test_real_outputs_only_go_to_the_private_folder():
    model_dir, table_dir = output_dirs("REAL")
    assert model_dir == table_dir and model_dir.is_relative_to(paths.PRIVATE_DIR)
    assert output_dirs("SYNTHETIC") == (paths.MODELS_DIR, paths.REPORTS_DIR)


# ---- the regularisation strength at the edge of its grid ----------------------------------------------

def test_an_edge_of_the_grid_is_named_and_a_single_value_has_none():
    assert grid_edge(0.01, C_GRID) == "lowest" and grid_edge(10.0, C_GRID) == "highest"
    assert grid_edge(0.1, C_GRID) == "" and grid_edge(1.0, C_GRID) == ""
    assert grid_edge(0.1, (0.1,)) == "" and grid_edge(10.0, (10.0, 0.01)) == "highest"


def test_the_edge_is_recorded_in_the_model_the_folds_and_the_file(ds, tmp_path):
    train = ds.rows.iloc[training_rows(ds.rows, ds.rows.origin.max())]
    model = fit_logistic(train, ds.features, SETTINGS, c_grid=(0.1, 0.1000001))
    assert model.c_edge == grid_edge(model.c, (0.1, 0.1000001)) and model.c_grid == (0.1, 0.1000001)
    document = model_document(model, train, ds, SETTINGS, data_label="SYNTHETIC", delays={D: 2, L: 3}, inputs={"barangays.csv": paths.BARANGAYS}, towns=TOWNS, calendar=CALENDAR)
    assert document["regularisation_grid"] == [0.1, 0.1000001] and document["regularisation_c_at_grid_edge"] == (model.c_edge or None)
    result = run_walk_forward(ds.rows, ds.features, SplitSettings(min_train_weeks=80, refit_weeks=40, min_train_positives=10), boosting=False, c_grid=(0.01, 0.1))
    run = result.report[result.report.skipped == ""]
    assert {"c", "c_edge"} <= set(result.report.columns) and run.c.isin([0.01, 0.1]).all()
    assert set(result.c_edge) == set(run[run.c_edge != ""].fold_start)
    assert set(result.c_edge.values()) <= {"lowest", "highest"}
    # a two-value grid has an edge whichever value is chosen
    assert len(result.c_edge) == run.fold_start.nunique()
