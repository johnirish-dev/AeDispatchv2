"""Walk-forward folds: always train on the past, test on what came next, never shuffled.

A fold starts at decision week s and covers `refit_weeks` weeks. Its training rows are those whose
LABEL was already known at s (not merely those with an earlier decision week): the label of week o
looks at o+1 and o+2, and those counts arrive after the reporting delay. The same rule applies to
the inner folds used to choose the regularisation strength and to calibrate.

Every number here is a setting, to be decided again when real data arrives (see HANDOFF).
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd


@dataclass(frozen=True)
class SplitSettings:
    min_train_weeks: int = 52  # distinct decision weeks with a known label needed before the first test
    refit_weeks: int = 4
    holdout_weeks: int = 0  # the last N decision weeks are never trained or tested on (0: nothing held back)
    min_train_positives: int = 50  # positive rows a fold needs, or it is skipped
    inner_folds: int = 4

    def __post_init__(self):
        if self.min_train_weeks < 1 or self.refit_weeks < 1 or self.inner_folds < 1 or self.holdout_weeks < 0 or self.min_train_positives < 1:
            raise ValueError("split settings must be positive (holdout_weeks may be 0)")


@dataclass(frozen=True)
class Fold:
    start: int  # calendar index of the first test decision week
    end: int  # one past the last
    train: np.ndarray  # row positions
    test: np.ndarray
    skipped: str = ""  # why the fold is not run; empty if it is


def training_rows(rows: pd.DataFrame, at: int) -> np.ndarray:
    """Positions of the rows whose label was known at decision week `at`."""
    known = rows["label_known"].to_numpy()
    return np.flatnonzero(~np.isnan(known) & (np.nan_to_num(known, nan=np.inf) <= at))


def usable_rows(rows: pd.DataFrame, settings: SplitSettings) -> pd.DataFrame:
    """The rows left after holding back the last `holdout_weeks` decision weeks."""
    if not settings.holdout_weeks:
        return rows
    return rows[rows["origin"] <= rows["origin"].max() - settings.holdout_weeks]


def walk_forward(rows: pd.DataFrame, settings: SplitSettings) -> list[Fold]:
    """The folds over `rows` (already without the holdout). Folds that cannot be trained are returned
    with the reason in `skipped`, so nothing disappears silently."""
    origin = rows["origin"].to_numpy()
    y = rows["y"].to_numpy()
    if not len(rows):
        return []
    first = None
    for candidate in range(int(origin.min()), int(origin.max()) + 1):
        train = training_rows(rows, candidate)
        if len(np.unique(origin[train])) >= settings.min_train_weeks:
            first = candidate
            break
    if first is None:
        return []
    folds = []
    for start in range(first, int(origin.max()) + 1, settings.refit_weeks):
        end = start + settings.refit_weeks
        train = training_rows(rows, start)
        test = np.flatnonzero((origin >= start) & (origin < end))
        positives = int(np.nansum(y[train]))
        reason = ""
        if not len(test):
            reason = "no rows in the test weeks"
        elif positives < settings.min_train_positives:
            reason = f"only {positives} positive training rows (at least {settings.min_train_positives} needed)"
        folds.append(Fold(start, end, train, test, reason))
    return folds


def inner_folds(train: pd.DataFrame, settings: SplitSettings) -> list[tuple[np.ndarray, np.ndarray]]:
    """Walk-forward folds inside a training window, as positions in `train`. The later half of the
    window's decision weeks is cut into `inner_folds` consecutive validation blocks; each is predicted
    by rows whose labels were known when the block began."""
    origins = np.unique(train["origin"].to_numpy())
    if len(origins) < 2 * settings.inner_folds:
        return []
    origin = train["origin"].to_numpy()
    folds = []
    for block in np.array_split(origins[len(origins) // 2 :], settings.inner_folds):
        fit = training_rows(train, int(block[0]))
        validate = np.flatnonzero((origin >= block[0]) & (origin <= block[-1]))
        if len(fit) and len(validate):
            folds.append((fit, validate))
    return folds
