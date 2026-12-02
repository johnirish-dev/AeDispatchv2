"""Moran's I: do neighbouring barangays have similar values more than chance would give?

Written by hand with numpy (no PySAL). `x` holds one value per barangay (for example cases per
1,000 people over some weeks) in `Adjacency.codes` order, and `w` is the 0/1 neighbour matrix
from `Adjacency.matrix()`. The weights are row-standardised, so a barangay's spatial lag is the
average of its neighbours' deviations from the mean.

Global I (one number for the whole municipality)
    z = x - mean(x);  I = (z' W z) / (z' z)
    Expected value with no spatial pattern: -1 / (n - 1). Values well above that mean similar
    values cluster; well below means neighbours differ (a checkerboard).

Local I (one value per barangay, Anselin's LISA)
    I_i = z_i * (sum_j w_ij z_j) / m2,  m2 = (z' z) / n
    Each barangay falls in a quadrant: High-High (a high value among high neighbours), Low-Low,
    High-Low or Low-High (a high or low value among opposite neighbours).

Significance comes from random permutations of the values over the barangays (the same seed gives
the same answer). The p-values are "pseudo p-values": (1 + number of permutations at least as
extreme) / (permutations + 1), doubled for a two-sided test.

Caution: the local test is run once per barangay (54 times), so at the usual 0.05 level about
three barangays will look significant by chance alone. Treat clusters as a prompt to look, not as
proof. There is no multiple-testing correction here.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from model.spatial import row_standardised

PERMUTATIONS = 999
PERMUTATION_SEED = 20261202
ALPHA = 0.05


@dataclass(frozen=True)
class GlobalMoran:
    n: int
    i: float
    expected: float
    permutation_mean: float
    permutation_sd: float
    z_score: float
    p_value: float  # two-sided pseudo p-value
    permutations: int

    def describe(self) -> str:
        return (
            f"Moran's I = {self.i:.3f} (expected {self.expected:.3f} with no pattern), z = {self.z_score:.2f}, "
            f"pseudo p = {self.p_value:.3f} from {self.permutations} permutations, n = {self.n}"
        )


def _check(x: np.ndarray, w: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    x = np.asarray(x, dtype=float)
    if x.ndim != 1 or w.shape != (len(x), len(x)):
        raise ValueError(f"x must have one value per barangay and w must be {len(x)} x {len(x)}")
    if not np.isfinite(x).all():
        raise ValueError("x has missing or infinite values")
    if not np.allclose(w, w.T) or np.diag(w).any():
        raise ValueError("w must be symmetric with a zero diagonal")
    z = x - x.mean()
    if np.allclose(z, 0):
        raise ValueError("every value is the same, so Moran's I is not defined")
    return z, row_standardised(w)


def _pseudo_p(observed: float, centre: float, simulated: np.ndarray) -> float:
    """One-sided pseudo p-value in the direction of the observed deviation, doubled and capped at 1."""
    if observed >= centre:
        extreme = int((simulated >= observed).sum())
    else:
        extreme = int((simulated <= observed).sum())
    return min(1.0, 2.0 * (extreme + 1) / (len(simulated) + 1))


def global_morans_i(x: np.ndarray, w: np.ndarray, *, permutations: int = PERMUTATIONS, seed: int = PERMUTATION_SEED) -> GlobalMoran:
    z, ws = _check(x, w)
    n = len(z)
    denominator = float(z @ z)
    observed = float(z @ ws @ z) / denominator  # row-standardised weights sum to n, so no extra factor
    rng = np.random.default_rng(seed)
    shuffled = np.array([rng.permutation(z) for _ in range(permutations)])
    simulated = (shuffled * (shuffled @ ws.T)).sum(axis=1) / denominator
    sd = float(simulated.std(ddof=1))
    return GlobalMoran(
        n=n, i=observed, expected=-1.0 / (n - 1), permutation_mean=float(simulated.mean()), permutation_sd=sd,
        z_score=(observed - float(simulated.mean())) / sd if sd > 0 else float("nan"),
        p_value=_pseudo_p(observed, float(simulated.mean()), simulated), permutations=permutations,
    )


def local_morans_i(
    x: np.ndarray, w: np.ndarray, *, permutations: int = PERMUTATIONS, seed: int = PERMUTATION_SEED, alpha: float = ALPHA
) -> pd.DataFrame:
    """One row per barangay (in the order of `x`): local I, standardised value, spatial lag, p-value,
    quadrant and cluster label. A cluster is only named when the two-sided pseudo p-value is at most `alpha`."""
    z, ws = _check(x, w)
    n = len(z)
    m2 = float(z @ z) / n
    lag = ws @ z
    local = z * lag / m2
    rng = np.random.default_rng(seed)
    neighbour_counts = (w > 0).sum(axis=1)
    p_values = np.empty(n)
    for i in range(n):
        others = np.delete(z, i)  # conditional permutation: z_i stays, the others are shuffled among the other places
        k = int(neighbour_counts[i])
        draws = rng.random((permutations, n - 1)).argsort(axis=1)[:, :k]
        simulated = z[i] * others[draws].mean(axis=1) / m2
        p_values[i] = _pseudo_p(local[i], float(simulated.mean()), simulated)

    high, lag_high = z > 0, lag > 0
    quadrant = np.where(high & lag_high, "High-High", np.where(~high & ~lag_high, "Low-Low", np.where(high, "High-Low", "Low-High")))
    return pd.DataFrame({
        "position": np.arange(n), "z": z, "lag": lag, "local_i": local, "p_value": p_values, "quadrant": quadrant,
        "cluster": np.where(p_values <= alpha, quadrant, "Not significant"),
    })
