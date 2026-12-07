"""The files the model produces.

- The model file (JSON): everything the app needs to compute a probability (feature order, scaling,
  coefficients with the calibration already folded in) and everything needed to say how it was made.
  It carries the data label (SYNTHETIC or REAL) and no timestamp. Cut-offs are empty until Stage 8.
- The scores table (CSV): one probability per barangay and decision week, ranked within its town.
  A "top" mark appears only for towns whose weekly inspection capacity is set.

SYNTHETIC outputs: the model file in data/models/ (committed), tables in reports/ (git-ignored).
REAL outputs go only to data/private/, which is never committed.
"""

from __future__ import annotations

import hashlib
import json
import platform
from dataclasses import asdict
from pathlib import Path

import numpy as np
import pandas as pd
import sklearn

from model import paths
from model.features import FEATURE_DEFINITIONS, TOWN_PREFIX, Dataset
from model.splits import SplitSettings, training_rows, usable_rows
from model.towns import Town
from model.train import C_GRID, LogisticModel, fit_logistic
from model.week_calendar import WeekCalendar

FORMAT = 1


def output_dirs(data_label: str) -> tuple[Path, Path]:
    """(where the model file goes, where the tables go)."""
    if data_label == "SYNTHETIC":
        return paths.MODELS_DIR, paths.REPORTS_DIR
    private = paths.PRIVATE_DIR / "models"
    return private, private


def file_sha256(path: Path) -> str:
    # Line endings are normalised so a Windows checkout and a Linux one give the same hash.
    return hashlib.sha256(Path(path).read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def final_model(dataset: Dataset, settings: SplitSettings, c_grid=C_GRID) -> tuple[LogisticModel, pd.DataFrame]:
    """The model trained on every row whose label is known by the last usable decision week."""
    rows = usable_rows(dataset.rows, settings)
    train = rows.iloc[training_rows(rows, int(rows["origin"].max()))]
    positives = int(train["y"].sum())
    if positives < settings.min_train_positives:
        raise ValueError(f"only {positives} positive training rows; at least {settings.min_train_positives} are needed")
    return fit_logistic(train, dataset.features, settings, c_grid), train


def model_document(
    model: LogisticModel, train: pd.DataFrame, dataset: Dataset, settings: SplitSettings, *,
    data_label: str, delays: dict[str, int], inputs: dict[str, Path], towns: list[Town], calendar: WeekCalendar,
) -> dict:
    names = {t.psgc: t.name for t in towns}
    windows = {}
    for town in dataset.towns:
        mine = train[train["town_psgc"] == town]
        windows[town] = {
            "name": names.get(town, town),
            "reporting_delay_weeks": delays[town],
            "rows": len(mine),
            "positives": int(mine["y"].sum()),
            "first_decision_week": calendar.weeks[int(mine["origin"].min())].label if len(mine) else None,
            "last_decision_week": calendar.weeks[int(mine["origin"].max())].label if len(mine) else None,
        }
    definitions = {f: FEATURE_DEFINITIONS.get(f, f"1 for barangays of town {f.removeprefix(TOWN_PREFIX)}, otherwise 0") for f in model.features}
    return {
        "format": FORMAT,
        "data_label": data_label,
        "note": "SYNTHETIC: trained on made-up data. The coefficients are not findings." if data_label == "SYNTHETIC" else "",
        "model": "L2 logistic regression; probability = sigmoid(intercept + sum(coefficient * (value - mean) / scale))",
        "features": list(model.features),
        "feature_definitions": definitions,
        "mean": [float(v) for v in model.mean],
        "scale": [float(v) for v in model.scale],
        "coefficients": [float(v) for v in model.coefficients],
        "intercept": float(model.intercept),
        "before_calibration": {"coefficients": [float(v) for v in model.raw_coefficients], "intercept": float(model.raw_intercept)},
        "calibration": {"method": "Platt scaling on out-of-fold scores", "a": model.calibration_a, "b": model.calibration_b, "note": model.calibration_note},
        "regularisation_c": model.c,
        "regularisation_grid": list(model.c_grid),
        "regularisation_c_at_grid_edge": model.c_edge or None,
        "constant_features": model.constant_features,
        "cut_offs": None,
        "label": {k: v for k, v in asdict(dataset.settings).items() if k.startswith("label") or k in ("horizon_weeks", "window_weeks")},
        "town_indicator": dataset.settings.town_indicator,
        "split_settings": asdict(settings),
        "towns": windows,
        "inputs_sha256": {name: file_sha256(path) for name, path in sorted(inputs.items())},
        "versions": {"python": platform.python_version(), "numpy": np.__version__, "pandas": pd.__version__, "scikit-learn": sklearn.__version__},
    }


def write_model(document: dict, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")


def load_model(path: Path) -> dict:
    document = json.loads(Path(path).read_text(encoding="utf-8"))
    n = len(document.get("features", []))
    if document.get("format") != FORMAT or document.get("data_label") not in ("SYNTHETIC", "REAL") or not n:
        raise ValueError(f"{path}: not a model file this code understands")
    if any(len(document[key]) != n for key in ("mean", "scale", "coefficients")):
        raise ValueError(f"{path}: mean, scale and coefficients must match the features")
    return document


def predict(document: dict, values: dict[str, float]) -> float:
    """The probability from a model file, exactly as the app will compute it."""
    total = document["intercept"]
    for name, mean, scale, coefficient in zip(document["features"], document["mean"], document["scale"], document["coefficients"]):
        total += coefficient * (values[name] - mean) / scale
    return float(1.0 / (1.0 + np.exp(-total)))


def prediction_fixture(document: dict) -> dict:
    """A few feature rows and the probability the model file gives them, for checking the app's arithmetic."""
    names, mean, scale = document["features"], document["mean"], document["scale"]
    shifts = {
        "every feature at its mean": [0.0] * len(names),
        "every feature one standard deviation up": [1.0] * len(names),
        "alternating": [1.5 if i % 2 else -0.5 for i in range(len(names))],
        "far from the data": [6.0 if i % 3 == 0 else -2.0 for i in range(len(names))],
    }
    cases = []
    for label, shift in shifts.items():
        values = {n: m + s * k for n, m, s, k in zip(names, mean, scale, shift)}
        cases.append({"name": label, "values": values, "probability": predict(document, values)})
    return {"data_label": document["data_label"], "model_file": f"data/models/{document['data_label']}_model.json", "cases": cases}


def scores_table(predictions: pd.DataFrame, towns: list[Town], data_label: str, probability: str = "p_logistic") -> pd.DataFrame:
    """Ranks each decision week's barangays within their own town. `top` is set only where the town's
    weekly capacity is known; elsewhere it stays empty."""
    capacity = {t.psgc: t.barangays_inspected_per_week for t in towns}
    table = predictions.sort_values(["origin", "town_psgc", probability, "psgc"], ascending=[True, True, False, True], kind="stable").copy()
    table["rank_in_town"] = table.groupby(["origin", "town_psgc"]).cumcount() + 1
    table["top"] = [("" if capacity.get(t) is None else str(int(r <= capacity[t]))) for t, r in zip(table["town_psgc"], table["rank_in_town"])]
    table["data_label"] = data_label
    return table.reset_index(drop=True)
