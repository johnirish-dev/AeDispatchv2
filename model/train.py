"""Training: regularised logistic regression (the model the app will use) and gradient boosting
(a benchmark that stays in Python).

Logistic regression
- Features are standardised with the training rows' mean and standard deviation only.
- L2 penalty, class_weight "balanced" because positives are rare. The strength C is picked from a
  small fixed grid by out-of-fold log loss (balanced) inside the training window.
- Balanced weighting inflates probabilities, so they are calibrated (Platt scaling: a logistic fit of
  the label on the linear score) using ONLY out-of-fold scores from the inner folds, never the rows a
  model was fitted on. The calibration is then folded into the coefficients, so the app needs only a
  dot product and a sigmoid. If it cannot be fitted, the model says so and stays uncalibrated.

This module computes no performance figures; that is Stage 7.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression

from model.splits import Fold, SplitSettings, inner_folds, walk_forward

SEED = 20261203
C_GRID = (0.01, 0.1, 1.0, 10.0)
MIN_CALIBRATION_POSITIVES = 10
BOOSTING = {
    "learning_rate": 0.05, "max_iter": 150, "max_leaf_nodes": 15, "min_samples_leaf": 50,
    "l2_regularization": 1.0, "class_weight": "balanced", "early_stopping": False, "random_state": SEED,
}


def sigmoid(z: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(z, -700, 700)))


@dataclass
class LogisticModel:
    features: list[str]
    mean: np.ndarray
    scale: np.ndarray
    raw_coefficients: np.ndarray  # before calibration
    raw_intercept: float
    c: float
    calibration_a: float
    calibration_b: float
    calibration_note: str  # "" when calibrated, otherwise why not
    constant_features: list[str]
    c_grid: tuple[float, ...] = C_GRID
    c_edge: str = ""  # "lowest" or "highest" when C is at that end of its grid, otherwise ""

    @property
    def coefficients(self) -> np.ndarray:
        return self.raw_coefficients * self.calibration_a

    @property
    def intercept(self) -> float:
        return self.raw_intercept * self.calibration_a + self.calibration_b

    def probability(self, x: np.ndarray) -> np.ndarray:
        z = (np.asarray(x, dtype=float) - self.mean) / self.scale
        return sigmoid(z @ self.coefficients + self.intercept)


def _standardise(x: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    mean = x.mean(axis=0)
    scale = x.std(axis=0)
    constant = scale <= 1e-12
    scale = np.where(constant, 1.0, scale)
    return mean, scale, constant


def grid_edge(c: float, grid) -> str:
    """"lowest" or "highest" when `c` is at that end of the grid (a grid of one value has no edge)."""
    values = sorted(grid)
    if len(values) < 2:
        return ""
    return "lowest" if c == values[0] else "highest" if c == values[-1] else ""


def _fit_raw(x: np.ndarray, y: np.ndarray, c: float):
    mean, scale, constant = _standardise(x)
    model = LogisticRegression(C=c, class_weight="balanced", solver="lbfgs", max_iter=2000, tol=1e-8)
    model.fit((x - mean) / scale, y)
    return mean, scale, constant, model.coef_[0].copy(), float(model.intercept_[0])


def _balanced_log_loss(y: np.ndarray, p: np.ndarray) -> float:
    p = np.clip(p, 1e-12, 1 - 1e-12)
    positive, negative = y == 1, y == 0
    return float(-(np.log(p[positive]).mean() + np.log(1 - p[negative]).mean()) / 2)


def _out_of_fold_scores(train: pd.DataFrame, features: list[str], c: float, folds) -> tuple[np.ndarray, np.ndarray]:
    x, y = train[features].to_numpy(dtype=float), train["y"].to_numpy(dtype=float)
    scores, labels = [], []
    for fit, validate in folds:
        if len(np.unique(y[fit])) < 2:
            continue
        mean, scale, _, coef, intercept = _fit_raw(x[fit], y[fit], c)
        scores.append((x[validate] - mean) / scale @ coef + intercept)
        labels.append(y[validate])
    if not scores:
        return np.empty(0), np.empty(0)
    return np.concatenate(scores), np.concatenate(labels)


def _platt(scores: np.ndarray, labels: np.ndarray) -> tuple[float, float, str]:
    positives = int(labels.sum()) if len(labels) else 0
    if positives < MIN_CALIBRATION_POSITIVES or positives == len(labels):
        return 1.0, 0.0, f"not calibrated: {positives} positive out-of-fold rows (at least {MIN_CALIBRATION_POSITIVES} and some negatives needed)"
    fit = LogisticRegression(C=np.inf, solver="lbfgs", max_iter=2000, tol=1e-10).fit(scores.reshape(-1, 1), labels)
    a, b = float(fit.coef_[0, 0]), float(fit.intercept_[0])
    if a <= 0:
        return 1.0, 0.0, "not calibrated: out-of-fold scores did not rise with the label"
    return a, b, ""


def fit_logistic(train: pd.DataFrame, features: list[str], settings: SplitSettings, c_grid=C_GRID) -> LogisticModel:
    """`train` rows must all have a known label (y 0 or 1) and `origin`, `label_known`."""
    y = train["y"].to_numpy(dtype=float)
    if np.isnan(y).any() or len(np.unique(y)) < 2:
        raise ValueError("training rows need known labels of both classes")
    folds = inner_folds(train, settings)
    candidates = []
    for c in c_grid:
        scores, labels = _out_of_fold_scores(train, features, c, folds)
        usable = len(labels) and 0 < labels.sum() < len(labels)
        candidates.append((_balanced_log_loss(labels, sigmoid(scores)) if usable else np.inf, c, scores, labels))
    loss, c, scores, labels = min(candidates, key=lambda t: (t[0], t[1]))
    if not np.isfinite(loss):
        c = float(c_grid[len(c_grid) // 2 - 1])
        scores, labels = np.empty(0), np.empty(0)
    a, b, note = _platt(scores, labels)
    mean, scale, constant, coef, intercept = _fit_raw(train[features].to_numpy(dtype=float), y, c)
    return LogisticModel(
        list(features), mean, scale, coef, intercept, float(c), a, b, note,
        [f for f, flat in zip(features, constant) if flat], tuple(c_grid), grid_edge(float(c), c_grid),
    )


def fit_boosting(train: pd.DataFrame, features: list[str]) -> HistGradientBoostingClassifier:
    return HistGradientBoostingClassifier(**BOOSTING).fit(train[features].to_numpy(dtype=float), train["y"].to_numpy(dtype=int))


@dataclass
class WalkForwardResult:
    predictions: pd.DataFrame  # psgc, town_psgc, origin, origin_week, y, label_rule, p_logistic, p_boosting, fold_start
    folds: list[Fold]
    report: pd.DataFrame  # one row per fold and town
    uncalibrated: list[int]  # fold starts whose logistic model could not be calibrated
    c_edge: dict[int, str] = field(default_factory=dict)  # fold start -> "lowest"/"highest", only for folds whose C sat at an edge of its grid


def run_walk_forward(rows: pd.DataFrame, features: list[str], settings: SplitSettings, *, boosting: bool = True, c_grid=C_GRID) -> WalkForwardResult:
    folds = walk_forward(rows, settings)
    predictions, report, uncalibrated, edges = [], [], [], {}
    towns = sorted(rows["town_psgc"].unique())
    for fold in folds:
        train, test = rows.iloc[fold.train], rows.iloc[fold.test]
        first_row = len(report)
        for town in towns:
            tr, te = train[train["town_psgc"] == town], test[test["town_psgc"] == town]
            report.append({
                "fold_start": fold.start, "town_psgc": town, "train_rows": len(tr), "train_positives": int(tr["y"].sum()),
                "test_rows": len(te), "testable_rows": int(te["y"].notna().sum()), "test_positives": int(te["y"].sum(skipna=True)),
                "skipped": fold.skipped,
            })
        if fold.skipped:
            continue
        model = fit_logistic(train, features, settings, c_grid)
        if model.calibration_note:
            uncalibrated.append(fold.start)
        if model.c_edge:
            edges[fold.start] = model.c_edge
        for line in report[first_row:]:
            line["c"], line["c_edge"] = model.c, model.c_edge
        out = test[["psgc", "town_psgc", "origin", "origin_week", "y", "label_rule"]].copy()
        x = test[features].to_numpy(dtype=float)
        out["p_logistic"] = model.probability(x)
        out["p_boosting"] = fit_boosting(train, features).predict_proba(x)[:, 1] if boosting else np.nan
        out["fold_start"] = fold.start
        predictions.append(out)
    columns = ["psgc", "town_psgc", "origin", "origin_week", "y", "label_rule", "p_logistic", "p_boosting", "fold_start"]
    table = pd.concat(predictions, ignore_index=True) if predictions else pd.DataFrame(columns=columns)
    return WalkForwardResult(table, folds, pd.DataFrame(report), uncalibrated, edges)
