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
proof. Ties count as extreme: with mostly equal values, a simulated value equal to the observed one in
exact arithmetic can differ from it in the last digits, and must not be taken as less extreme (before
2026-12-16 the numpy path did, which made p-values too small where values repeat). `cluster` has no multiple-testing correction. `q_value` and `stands_out` do correct for testing
every barangay at once (Benjamini-Hochberg false discovery rate), and are what the app's map shows.

The app computes the same statistics in src/algorithms/moran.ts. numpy's random generator cannot be
reproduced there, so both also take `rand`, a source of numbers in [0, 1) (mulberry32): with it,
Python and TypeScript do the same arithmetic on the same draws and give identical results
(tests/fixtures/shared/moran.json, written by model.shared_moran_fixture).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

import numpy as np
import pandas as pd

from model.spatial import row_standardised

PERMUTATIONS = 999
PERMUTATION_SEED = 20261202
ALPHA = 0.05
MAP_PERMUTATIONS = 9999  # the app's map: the smallest p must be small enough to pass the correction
TIE = 1e-12  # simulated values this close to the observed one count as equal to it (as extreme as it)

Rand = Callable[[], float]


def mulberry32(seed: int) -> Rand:
    """The generator of src/sim/random.ts, bit for bit."""
    a = seed & 0xFFFFFFFF

    def next_number() -> float:
        nonlocal a
        a = (a + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((a ^ (a >> 15)) * (1 | a)) & 0xFFFFFFFF
        t = ((t + (((t ^ (t >> 7)) * (61 | t)) & 0xFFFFFFFF)) & 0xFFFFFFFF) ^ t
        return (t ^ (t >> 14)) / 4294967296

    return next_number


def benjamini_hochberg(p_values) -> list[float]:
    """The adjusted p-value (q) of each test, in the order given. Calling "significant" every test with
    q <= alpha keeps the expected share of false ones among them at most alpha."""
    m = len(p_values)
    order = sorted(range(m), key=lambda i: p_values[i])
    q = [1.0] * m
    smallest = 1.0
    for rank in range(m, 0, -1):
        i = order[rank - 1]
        smallest = min(smallest, float(p_values[i]) * m / rank)
        q[i] = smallest
    return q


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


def _pseudo_p(observed: float, centre: float, simulated: np.ndarray, tie: float = TIE) -> float:
    """One-sided pseudo p-value in the direction of the observed deviation, doubled and capped at 1."""
    if observed >= centre:
        extreme = int((simulated >= observed - tie).sum())
    else:
        extreme = int((simulated <= observed + tie).sum())
    return min(1.0, 2.0 * (extreme + 1) / (len(simulated) + 1))


def _total(values) -> float:
    total = 0.0
    for v in values:  # not sum(): Python's is compensated, so its last digits differ from a plain loop
        total += v
    return total


def _plain(x: np.ndarray, w: np.ndarray) -> tuple[list[float], list[list[int]]]:
    """Deviations from the mean and each barangay's neighbours, added up as src/algorithms/moran.ts does."""
    values = [float(v) for v in x]
    mean = _total(values) / len(values)
    z = [v - mean for v in values]
    near = [[int(j) for j in np.flatnonzero(row)] for row in w]
    if any(not n for n in near):
        raise ValueError("a barangay has no neighbours")
    return z, near


def _lag(z: list[float], near: list[list[int]]) -> list[float]:
    return [_total(z[j] for j in n) / len(n) for n in near]


def _cross(z: list[float], near: list[list[int]]) -> float:
    return _total(a * b for a, b in zip(z, _lag(z, near)))


def _global_with(x: np.ndarray, w: np.ndarray, permutations: int, rand: Rand) -> GlobalMoran:
    z, near = _plain(x, w)
    n = len(z)
    denominator = _total(v * v for v in z)
    observed = _cross(z, near) / denominator
    simulated = []
    for _ in range(permutations):
        shuffled = list(z)
        for j in range(n - 1, 0, -1):
            r = int(rand() * (j + 1))
            shuffled[j], shuffled[r] = shuffled[r], shuffled[j]
        simulated.append(_cross(shuffled, near) / denominator)
    mean = _total(simulated) / permutations
    sd = (_total((s - mean) * (s - mean) for s in simulated) / (permutations - 1)) ** 0.5
    return GlobalMoran(
        n=n, i=observed, expected=-1.0 / (n - 1), permutation_mean=mean, permutation_sd=sd,
        z_score=(observed - mean) / sd if sd > 0 else float("nan"),
        p_value=_pseudo_p(observed, mean, np.array(simulated)), permutations=permutations,
    )


def global_morans_i(
    x: np.ndarray, w: np.ndarray, *, permutations: int = PERMUTATIONS, seed: int = PERMUTATION_SEED, rand: Rand | None = None
) -> GlobalMoran:
    z, ws = _check(x, w)
    if rand is not None:
        return _global_with(x, w, permutations, rand)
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


def _local_p_with(x: np.ndarray, w: np.ndarray, permutations: int, rand: Rand) -> tuple[list[float], list[float], list[float], list[float]]:
    """z, lag, local I and p per barangay, each barangay's neighbours drawn from the others without replacement."""
    z, near = _plain(x, w)
    n = len(z)
    m2 = _total(v * v for v in z) / n
    lag = _lag(z, near)
    local = [a * b / m2 for a, b in zip(z, lag)]
    p_values = []
    for i in range(n):
        others = z[:i] + z[i + 1:]
        k = len(near[i])
        simulated = []
        for _ in range(permutations):
            pool = others[:]
            total = 0.0
            for j in range(k):
                r = j + int(rand() * (n - 1 - j))
                pool[j], pool[r] = pool[r], pool[j]
                total += pool[j]
            simulated.append(z[i] * (total / k) / m2)
        p_values.append(_pseudo_p(local[i], _total(simulated) / permutations, np.array(simulated)))
    return z, lag, local, p_values


def local_morans_i(
    x: np.ndarray, w: np.ndarray, *, permutations: int = PERMUTATIONS, seed: int = PERMUTATION_SEED, alpha: float = ALPHA,
    rand: Rand | None = None,
) -> pd.DataFrame:
    """One row per barangay (in the order of `x`): local I, standardised value, spatial lag, p-value,
    quadrant and cluster label. A cluster is only named when the two-sided pseudo p-value is at most `alpha`.
    `q_value` is that p-value corrected for testing every barangay, and `stands_out` says whether q <= alpha."""
    z, ws = _check(x, w)
    n = len(z)
    m2 = float(z @ z) / n
    lag = ws @ z
    local = z * lag / m2
    if rand is not None:
        shared = _local_p_with(x, w, permutations, rand)
        z, lag, local, p_values = (np.array(part) for part in shared)
    else:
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
    q_values = np.array(benjamini_hochberg(p_values))
    return pd.DataFrame({
        "position": np.arange(n), "z": z, "lag": lag, "local_i": local, "p_value": p_values, "quadrant": quadrant,
        "cluster": np.where(p_values <= alpha, quadrant, "Not significant"),
        "q_value": q_values, "stands_out": q_values <= alpha,
    })
