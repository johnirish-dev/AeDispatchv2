import csv
import json

import numpy as np
import pytest
from shapely.geometry import box

from model import paths
from model.build_adjacency import build_all, town_tolerance
from model.registry import Barangay, load_registry
from model.towns import load_towns, town_of
from model.spatial import (
    ADJACENCY_COLUMNS, TOLERANCE_FACTOR, TOLERANCE_STATUS, Adjacency, SpatialError, build_adjacency, find_pairs,
    load_adjacency, load_boundaries, neighbour_mean, neighbour_sum, read_overrides, row_standardised, write_adjacency,
)

A, B, C, D, E = "0500503001", "0500503002", "0500503003", "0500503004", "0500503005"


def squares():
    """A is the square 0-100 m. B shares an edge with it, C touches only at a corner, D is 30 m away, E is 150 m away."""
    return {A: box(0, 0, 100, 100), B: box(100, 0, 200, 100), C: box(100, 100, 200, 200), D: box(-130, 0, -30, 100), E: box(0, 250, 100, 350)}


def kinds(adjacency):
    return {(r["psgc_a"], r["psgc_b"]): r["kind"] for r in adjacency.rows}


# ---- finding neighbours -----------------------------------------------------------------------------

def test_edge_corner_and_gap_pairs_are_told_apart():
    pairs = {(p.a, p.b): p for p in find_pairs(squares(), 60)}
    assert pairs[(A, B)].kind == "edge" and pairs[(A, B)].shared_edge_m == pytest.approx(100, abs=1)
    assert pairs[(A, C)].kind == "corner" and pairs[(A, C)].shared_edge_m < 2
    assert pairs[(A, D)].kind == "near" and pairs[(A, D)].gap_m == pytest.approx(30)
    assert (A, E) not in pairs  # 150 m away


def test_the_tolerance_decides_which_gaps_count():
    at = lambda tol: set(kinds(build_adjacency(squares(), tolerance_m=tol)))
    assert (A, D) not in at(0) and (A, B) in at(0) and (A, C) in at(0)
    assert (A, D) in at(30) and (A, E) not in at(100)
    assert (A, E) in at(150)


def test_a_gap_of_centimetres_counts_as_touching():
    shapes = {A: box(0, 0, 100, 100), B: box(100.02, 0, 200, 100)}
    row = build_adjacency(shapes, tolerance_m=0).rows[0]
    assert row["kind"] == "edge" and row["gap_m"] == 0.0


def test_neighbours_are_symmetric_and_nobody_is_their_own():
    adjacency = build_adjacency(squares(), tolerance_m=100)
    w = adjacency.matrix()
    assert (w == w.T).all() and not np.diag(w).any()
    assert adjacency.neighbours(A) == sorted([B, C, D])
    assert A in adjacency.neighbours(B)
    assert adjacency.codes == sorted(squares())


def test_islands_and_connected_groups():
    adjacency = build_adjacency(squares(), tolerance_m=0)
    assert adjacency.islands() == [D, E]
    assert [len(c) for c in adjacency.components()] == [3, 1, 1]


# ---- overrides ----------------------------------------------------------------------------------------

def test_overrides_add_and_remove_single_pairs_and_record_why():
    overrides = [
        {"psgc_a": A, "psgc_b": E, "action": "add", "reason": "joined by a bridge"},
        {"psgc_a": A, "psgc_b": C, "action": "remove", "reason": "only a map-drawing artefact"},
    ]
    adjacency = build_adjacency(squares(), tolerance_m=0, overrides=overrides)
    rows = {(r["psgc_a"], r["psgc_b"]): r for r in adjacency.rows}
    assert (A, C) not in rows
    assert rows[(A, E)]["kind"] == "added" and rows[(A, E)]["basis"] == "override: joined by a bridge"


def test_overrides_that_do_not_fit_are_refused():
    with pytest.raises(SpatialError, match="already a neighbour pair"):
        build_adjacency(squares(), tolerance_m=0, overrides=[{"psgc_a": A, "psgc_b": B, "action": "add", "reason": "x"}])
    with pytest.raises(SpatialError, match="not a neighbour pair"):
        build_adjacency(squares(), tolerance_m=0, overrides=[{"psgc_a": A, "psgc_b": E, "action": "remove", "reason": "x"}])


def test_the_overrides_file_is_checked(tmp_path):
    def write(rows):
        path = tmp_path / "overrides.csv"
        with open(path, "w", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            w.writerow(["psgc_a", "psgc_b", "action", "reason"])
            w.writerows(rows)
        return path

    codes = {A, B, C}
    assert read_overrides(write([[B, A, "add", "  because  "]]), codes) == [{"psgc_a": A, "psgc_b": B, "action": "add", "reason": "because"}]
    with pytest.raises(SpatialError) as err:
        read_overrides(write([[A, A, "add", "x"], [A, "0500509999", "add", "x"], [A, B, "swap", "x"], [A, B, "add", " "]]), codes)
    text = str(err.value)
    assert text.count("not a pair of different barangays") == 2 and "action must be add or remove" in text and "a reason is required" in text
    assert read_overrides(tmp_path / "missing.csv", codes) == []


def test_the_committed_overrides_table_is_empty_for_now():
    assert paths.ADJACENCY_OVERRIDES.read_text(encoding="utf-8").strip() == "psgc_a,psgc_b,action,reason"


# ---- the table and its checks ----------------------------------------------------------------------------

def test_a_pair_must_be_in_order_unique_and_known():
    row = lambda a, b: {"psgc_a": a, "psgc_b": b, "gap_m": 0, "shared_edge_m": 0, "kind": "edge", "basis": "x"}
    with pytest.raises(SpatialError, match="smaller code first"):
        Adjacency([A, B], [row(B, A)])
    with pytest.raises(SpatialError, match="twice"):
        Adjacency([A, B], [row(A, B), row(A, B)])
    with pytest.raises(SpatialError, match="not in the registry"):
        Adjacency([A, B], [row(A, C)])


def test_the_table_round_trips_through_its_file_with_codes_as_text(tmp_path):
    registry = [barangay(c) for c in squares()]
    adjacency = build_adjacency(squares(), tolerance_m=100)
    path = tmp_path / "adjacency.csv"
    write_adjacency(adjacency, path)
    assert path.read_text(encoding="utf-8").splitlines()[0] == ",".join(ADJACENCY_COLUMNS)
    again = load_adjacency(path, registry)
    assert (again.matrix() == adjacency.matrix()).all() and again.codes[0] == A


# ---- features --------------------------------------------------------------------------------------------

def test_row_standardising_and_neighbour_features_by_hand():
    w = np.array([[0, 1, 1], [1, 0, 0], [1, 0, 0]], dtype=float)
    assert row_standardised(w).tolist() == [[0, 0.5, 0.5], [1, 0, 0], [1, 0, 0]]
    x = np.array([10.0, 2.0, 4.0])
    assert neighbour_sum(x, w).tolist() == [6.0, 10.0, 10.0]
    assert neighbour_mean(x, w).tolist() == [3.0, 10.0, 10.0]
    weeks = np.array([[10.0, 0.0], [2.0, 4.0], [4.0, 8.0]])  # one column per week
    assert neighbour_mean(weeks, w).tolist() == [[3.0, 6.0], [10.0, 0.0], [10.0, 0.0]]


def test_a_barangay_without_neighbours_cannot_be_averaged():
    with pytest.raises(SpatialError, match="no neighbours"):
        row_standardised(np.array([[0, 1, 0], [1, 0, 0], [0, 0, 0]], dtype=float))


# ---- reading the boundary file -------------------------------------------------------------------------------

def barangay(code, name=None):
    return Barangay(code, name or f"Place {code[-1]}", 13.1, 123.7, 1.0, "test", 1000, 2020, "test")


def feature(code, name, polygon):
    return {"type": "Feature", "properties": {"adm4_psgc": int(code), "adm4_en": name}, "geometry": {"type": "Polygon", "coordinates": [list(polygon.exterior.coords)]}}


def write_boundaries(tmp_path, features):
    path = tmp_path / "boundaries.json"
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features}), encoding="utf-8")
    return path


def lonlat(x, y):
    return box(123.7 + x, 13.1 + y, 123.7 + x + 0.001, 13.1 + y + 0.001)


def test_boundaries_are_loaded_in_metres_keyed_by_ten_digit_codes(tmp_path):
    registry = [barangay(A, "Place 1"), barangay(B, "Place 2")]
    path = write_boundaries(tmp_path, [feature(A, "Place 1", lonlat(0, 0)), feature(B, "PLACE 2", lonlat(0.001, 0))])
    shapes = load_boundaries(path, registry)
    assert sorted(shapes) == [A, B]  # the file stores 500503001 as a number; the code is padded back to 10 digits
    assert shapes[A].bounds[2] - shapes[A].bounds[0] == pytest.approx(0.001 * 111_320 * np.cos(np.radians(13.13)), rel=1e-3)
    assert shapes[A].distance(shapes[B]) == pytest.approx(0, abs=1e-6)


def test_a_boundary_file_that_does_not_match_the_registry_is_refused(tmp_path):
    registry = [barangay(A, "Place 1"), barangay(B, "Place 2")]
    bowtie = {"type": "Feature", "properties": {"adm4_psgc": int(B), "adm4_en": "Place 2"}, "geometry": {"type": "Polygon", "coordinates": [[[123.7, 13.1], [123.701, 13.101], [123.701, 13.1], [123.7, 13.101], [123.7, 13.1]]]}}
    path = write_boundaries(tmp_path, [feature(A, "Different name", lonlat(0, 0)), bowtie, feature("0500509999", "Stranger", lonlat(0.01, 0))])
    with pytest.raises(SpatialError) as err:
        load_boundaries(path, registry)
    text = str(err.value)
    assert "differs from the registry name" in text and "not valid" in text and "not in the registry" in text
    with pytest.raises(SpatialError, match="has no outline"):
        load_boundaries(write_boundaries(tmp_path, [feature(A, "Place 1", lonlat(0, 0))]), registry)


# ---- a tolerance per town -------------------------------------------------------------------------

def test_each_town_uses_its_own_tolerance_and_a_border_pair_uses_the_larger():
    first, second, third, fourth = "0500503001", "0500503002", "0500506001", "0500506002"
    shapes = {first: box(0, 0, 100, 100), second: box(180, 0, 280, 100), third: box(0, 180, 100, 280), fourth: box(180, 180, 280, 280)}
    tolerances = {"0500503000": 100.0, "0500506000": 50.0}  # every straight gap here is 80 m
    rows = {(r["psgc_a"], r["psgc_b"]): r for r in build_adjacency(shapes, tolerance_m=tolerances).rows}
    assert (first, second) in rows  # inside the 100 m town
    assert (third, fourth) not in rows  # inside the 50 m town
    assert rows[(first, third)]["basis"].startswith("across a town border, please check; gap at most 100 m")
    assert "across" not in rows[(first, second)]["basis"]
    with pytest.raises(SpatialError, match="no neighbour tolerance"):
        build_adjacency(shapes, tolerance_m={"0500503000": 100.0})


def test_the_recorded_tolerances_are_twice_each_towns_largest_border_error():
    assert TOLERANCE_FACTOR == 2.0
    towns = load_towns()
    for t in towns:
        assert t.neighbour_tolerance_m == town_tolerance(t)
    assert [t.neighbour_tolerance_m for t in towns] == [129.7, 63.9]


# ---- overlapping outlines --------------------------------------------------------------------------

def test_outlines_that_cover_the_same_ground_are_marked_as_overlapping():
    row = build_adjacency({A: box(0, 0, 100, 100), B: box(80, 0, 200, 100)}, tolerance_m=0).rows[0]
    assert row["kind"] == "overlap" and row["gap_m"] == 0.0


def test_restricting_to_one_group_drops_pairs_that_reach_outside():
    adjacency = build_adjacency(squares(), tolerance_m=100)
    part = adjacency.restrict([A, B])
    assert part.codes == [A, B] and part.neighbours(A) == [B]


# ---- the real neighbour table -----------------------------------------------------------------------------------

DARAGA, LEGAZPI = "0500503000", "0500506000"
REGISTRY = load_registry(paths.BARANGAYS)
CODE = {(b.town_psgc, b.name): b.psgc for b in REGISTRY}


@pytest.fixture(scope="module")
def committed():
    return load_adjacency(paths.ADJACENCY, REGISTRY)


@pytest.fixture(scope="module")
def built():
    return build_all()


def pairs_within(adjacency, town):
    return [r for r in adjacency.rows if town_of(r["psgc_a"]) == town == town_of(r["psgc_b"])]


def as_text(rows):
    return [{k: str(v) for k, v in r.items()} for r in rows]  # the file stores everything as text


def test_every_barangay_has_a_neighbour_and_the_towns_connect(committed):
    assert committed.codes == sorted(b.psgc for b in REGISTRY)
    assert committed.islands() == [] and len(committed.components()) == 1
    w = committed.matrix()
    assert (w == w.T).all() and not np.diag(w).any()
    cross = [r for r in committed.rows if town_of(r["psgc_a"]) != town_of(r["psgc_b"])]
    assert (len(pairs_within(committed, DARAGA)), len(pairs_within(committed, LEGAZPI)), len(cross)) == (138, 185, 26)
    for town in (DARAGA, LEGAZPI):
        part = committed.restrict([b.psgc for b in REGISTRY if b.town_psgc == town])
        assert part.islands() == [] and len(part.components()) == 1


def test_daraga_alone_gives_the_same_daraga_pairs(committed):
    only = [b for b in REGISTRY if b.town_psgc == DARAGA]
    town = next(t for t in load_towns() if t.psgc == DARAGA)
    alone = build_adjacency(load_boundaries(town.boundary_path(), only), tolerance_m={DARAGA: town.neighbour_tolerance_m})
    assert as_text(alone.rows) == as_text(pairs_within(committed, DARAGA))


def test_a_few_known_neighbours(committed):
    assert CODE[(DARAGA, "Sipi")] in committed.neighbours(CODE[(DARAGA, "Kimantong")])
    assert CODE[(DARAGA, "Burgos")] in committed.neighbours(CODE[(DARAGA, "Kinawitan")])  # a gap of centimetres, counted as touching
    assert CODE[(LEGAZPI, "Bgy. 54 - Mabinit")] in committed.neighbours(CODE[(DARAGA, "Alcala")])  # across the town border
    assert CODE[(DARAGA, "Mayon")] not in committed.neighbours(CODE[(DARAGA, "Alcala")])


def test_the_committed_table_and_review_list_are_what_the_build_makes(committed, built):
    registry, _, adjacency, _, report = built
    assert as_text(adjacency.rows) == as_text(committed.rows)
    text = paths.ADJACENCY_REPORT.read_text(encoding="utf-8")
    assert report == text
    assert TOLERANCE_STATUS == "PROVISIONAL" and "PROVISIONAL" in text and "## Pairs across a town border" in text
    for b in registry:
        assert f"**{b.name}**" in text
