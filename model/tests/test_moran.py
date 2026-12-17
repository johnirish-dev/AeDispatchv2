import json
from math import comb

import numpy as np
import pytest

from model import paths
from model.moran import ALPHA, benjamini_hochberg, global_morans_i, local_morans_i
from model.registry import load_registry
from model.shared_moran_fixture import FIXTURES, build
from model.spatial import SpatialError, load_adjacency, row_standardised


def line(n):
    w = np.zeros((n, n))
    for i in range(n - 1):
        w[i, i + 1] = w[i + 1, i] = 1
    return w


def lattice(rows, cols):
    """Rook neighbours on a rows x cols grid, numbered row by row."""
    n = rows * cols
    w = np.zeros((n, n))
    for r in range(rows):
        for c in range(cols):
            i = r * cols + c
            if c + 1 < cols:
                w[i, i + 1] = w[i + 1, i] = 1
            if r + 1 < rows:
                w[i, i + cols] = w[i + cols, i] = 1
    return w


def morans_by_loops(x, w):
    """Moran's I straight from the textbook formula, with explicit loops, for comparison."""
    n = len(x)
    ws = w / w.sum(axis=1, keepdims=True)
    z = x - x.mean()
    s0 = ws.sum()
    num = sum(ws[i, j] * z[i] * z[j] for i in range(n) for j in range(n))
    return (n / s0) * num / sum(z**2)


# ---- global I ------------------------------------------------------------------------------------------

def test_global_i_by_hand_on_a_line_of_five():
    # z = -2 -1 0 1 2; z'Wz = (-2)(-1) + (-1)(-1) + 0 + (1)(1) + (2)(1) = 6; z'z = 10
    g = global_morans_i(np.array([1.0, 2, 3, 4, 5]), line(5), permutations=99)
    assert g.i == pytest.approx(0.6)
    assert g.expected == pytest.approx(-0.25) and g.n == 5


def test_a_checkerboard_is_minus_one_and_a_smooth_slope_is_positive():
    ring = np.zeros((4, 4))
    for i in range(4):
        ring[i, (i + 1) % 4] = ring[(i + 1) % 4, i] = 1
    assert global_morans_i(np.array([1.0, -1, 1, -1]), ring, permutations=99).i == pytest.approx(-1.0)
    grid = lattice(6, 9)
    assert global_morans_i(np.tile(np.arange(9.0), 6), grid, permutations=99).i > 0.8


def test_global_i_matches_the_textbook_formula_with_loops():
    rng = np.random.default_rng(3)
    w = lattice(6, 9)
    for _ in range(3):
        x = rng.random(54) * 10
        assert global_morans_i(x, w, permutations=9).i == pytest.approx(morans_by_loops(x, w))


def test_global_i_does_not_change_when_values_are_shifted_or_scaled():
    x = np.random.default_rng(4).random(54)
    w = lattice(6, 9)
    base = global_morans_i(x, w, permutations=9).i
    assert global_morans_i(x * 1000 + 50, w, permutations=9).i == pytest.approx(base)


def test_a_strong_pattern_is_significant_and_random_values_are_not():
    w = lattice(6, 9)
    clustered = global_morans_i(np.tile(np.arange(9.0), 6), w)
    assert clustered.p_value <= 0.002 and clustered.z_score > 4
    noise = global_morans_i(np.random.default_rng(11).random(54), w)
    assert noise.p_value > 0.05 and abs(noise.i - noise.expected) < 0.2


def test_the_permutation_average_is_close_to_the_expected_value_and_the_seed_fixes_the_answer():
    w = lattice(6, 9)
    x = np.random.default_rng(5).random(54)
    a = global_morans_i(x, w, permutations=999, seed=1)
    assert a.permutation_mean == pytest.approx(a.expected, abs=0.02)
    assert a == global_morans_i(x, w, permutations=999, seed=1)
    assert a.p_value != global_morans_i(x, w, permutations=999, seed=2).p_value or a.permutation_mean != global_morans_i(x, w, permutations=999, seed=2).permutation_mean
    assert "Moran's I" in a.describe() and "999 permutations" in a.describe()


def test_bad_input_is_refused():
    w = lattice(2, 3)
    with pytest.raises(ValueError, match="every value is the same"):
        global_morans_i(np.ones(6), w)
    with pytest.raises(ValueError, match="one value per barangay"):
        global_morans_i(np.arange(5.0), w)
    with pytest.raises(ValueError, match="missing or infinite"):
        global_morans_i(np.array([1.0, 2, np.nan, 4, 5, 6]), w)
    asymmetric = w.copy()
    asymmetric[0, 1] = 0
    with pytest.raises(ValueError, match="symmetric"):
        global_morans_i(np.arange(6.0), asymmetric)
    with pytest.raises(SpatialError, match="no neighbours"):
        global_morans_i(np.arange(3.0), np.zeros((3, 3)))


# ---- local I ---------------------------------------------------------------------------------------------

def test_local_i_by_hand_on_a_line_of_five_and_it_adds_up_to_the_global_value():
    x = np.array([1.0, 2, 3, 4, 5])
    local = local_morans_i(x, line(5), permutations=99)
    # lag = average of the neighbours' z: -1, -1, 0, 1, 1; m2 = 10 / 5 = 2; I_i = z_i * lag_i / 2
    assert local["local_i"].tolist() == pytest.approx([1.0, 0.5, 0.0, 0.5, 1.0])
    assert local["lag"].tolist() == pytest.approx([-1, -1, 0, 1, 1])
    assert local["local_i"].sum() / 5 == pytest.approx(global_morans_i(x, line(5), permutations=9).i)
    assert local["quadrant"].tolist()[:2] == ["Low-Low", "Low-Low"] and local["quadrant"].tolist()[3:] == ["High-High", "High-High"]


def test_local_i_adds_up_to_n_times_the_global_value_on_random_data():
    w = lattice(6, 9)
    x = np.random.default_rng(8).random(54)
    local = local_morans_i(x, w, permutations=9)
    assert local["local_i"].sum() / 54 == pytest.approx(global_morans_i(x, w, permutations=9).i)


def test_quadrants_follow_the_value_and_its_neighbours():
    # an isolated high value among low ones is High-Low; an isolated low among high ones is Low-High
    w = lattice(3, 3)
    x = np.zeros(9)
    x[4] = 10.0
    q = local_morans_i(x, w, permutations=9)["quadrant"].tolist()
    assert q[4] == "High-Low"
    y = np.full(9, 10.0)
    y[4] = 0.0
    assert local_morans_i(y, w, permutations=9)["quadrant"].tolist()[4] == "Low-High"


def test_equal_values_count_as_ties_so_rounding_cannot_make_a_block_look_significant():
    """In a block of 4 high columns of 9, a place whose four neighbours are all high has the most extreme value it can
    have. Its exact two-sided p is 2 * C(23,4) / C(53,4) = 0.060, so it is not significant at 0.05. Before ties were
    counted, rounding decided whether a draw equal to it counted, and the test called nine such places clusters."""
    w = lattice(6, 9)
    x = np.tile(np.where(np.arange(9) < 4, 10.0, 0.0), 6)
    local = local_morans_i(x, w, permutations=4999)
    inside = 9 + 1  # second row, second column: all four neighbours are high
    assert local["quadrant"][inside] == "High-High"
    assert local["p_value"][inside] == pytest.approx(2 * comb(23, 4) / comb(53, 4), abs=0.02)
    assert local["cluster"][inside] == "Not significant"
    assert (local["cluster"] == "High-High").sum() <= 2
    assert local["p_value"].between(1 / 5000, 1).all()


def test_nothing_is_called_a_cluster_unless_p_is_at_most_alpha():
    local = local_morans_i(np.random.default_rng(2).random(54), lattice(6, 9))
    flagged = local["cluster"] != "Not significant"
    assert (local.loc[flagged, "p_value"] <= ALPHA).all() and (local.loc[~flagged, "p_value"] > ALPHA).all()


def test_the_same_seed_gives_the_same_local_results():
    w, x = lattice(6, 9), np.random.default_rng(9).random(54)
    assert local_morans_i(x, w, seed=3).equals(local_morans_i(x, w, seed=3))


# ---- on the real neighbour table, with SYNTHETIC cases ---------------------------------------------------------------

def test_runs_on_the_real_neighbours_with_the_synthetic_cases_but_proves_nothing_about_the_method():
    """A smoke test: the synthetic outbreaks spread to nearby barangays by construction, so a positive
    result here only shows the code runs, not that the method works."""
    import pandas as pd

    registry = load_registry(paths.BARANGAYS)
    adjacency = load_adjacency(paths.ADJACENCY, registry)
    file = next(paths.SYNTHETIC_DIR.glob("SYNTHETIC_weekly_cases_*.csv"))
    cases = pd.read_csv(file, dtype={"week": str, "barangay": str, "purok": str}, keep_default_na=False)
    last_year = cases[cases["week"].str.startswith("2025")].groupby(["municipality", "barangay"])["cases"].sum()
    by_code = {b.psgc: b for b in registry}
    rate = np.array([last_year[(by_code[c].town, by_code[c].name)] / by_code[c].population * 1000 for c in adjacency.codes])
    result = global_morans_i(rate, adjacency.matrix())
    assert np.isfinite(result.i) and 0 < result.p_value <= 1
    assert len(local_morans_i(rate, adjacency.matrix())) == len(registry)
    assert row_standardised(adjacency.matrix()).sum(axis=1).tolist() == pytest.approx([1.0] * len(registry))


def test_benjamini_hochberg_by_hand():
    # three tests: q = p * 3 / rank, and never larger than a later rank's
    assert benjamini_hochberg([0.01, 0.9, 0.02]) == pytest.approx([0.03, 0.9, 0.03])


def test_the_correction_only_removes_findings():
    x = np.zeros(9)
    x[:3] = 5.0
    local = local_morans_i(x, line(9), permutations=999)
    assert (local["q_value"] >= local["p_value"]).all()
    assert not (local["stands_out"] & (local["cluster"] == "Not significant")).any()


def test_shared_fixtures_are_current():
    # the app's Moran's I is tested against these files, so they must be what the reference gives now
    for town, file in FIXTURES.items():
        assert json.loads(file.read_text(encoding="utf-8")) == build(town), file.name


def test_the_fixtures_cover_the_correction_boundary_and_a_barangay_with_few_neighbours():
    for file in FIXTURES.values():
        fixture = json.loads(file.read_text(encoding="utf-8"))
        edge = next(c for c in fixture["cases"] if "boundary" in c["title"])
        q = [r["q"] for r in edge["local"]]
        assert any(0.03 < v <= 0.05 for v in q) and any(0.05 < v < 0.09 for v in q), file.name  # both sides of 0.05
        assert any("fewest neighbours" in c["title"] for c in fixture["cases"])
