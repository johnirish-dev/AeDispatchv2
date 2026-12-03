"""The neighbour rule checked on a small hand-drawn map, with every expected value worked out by hand.

The map (metres), towns A and B:

        A1, A2, A3, A4 are in town A; B1 is in town B.

             +------+          A3 touches A1 at one corner only
             |  A3  |
      +--+   +------+------+
      |B1|30m|  A1  |  A2  |          A4 stands alone 400 m east of A2
      +--+   +------+------+                                           [A4]

        A1 = (0,0)-(100,100)    A2 = (100,0)-(200,100)    A3 = (-100,100)-(0,200)
        A4 = (600,0)-(700,100)  B1 = (-130,0)-(-30,30): B1 is 70 m below A3, so they are not neighbours

Tolerances: town A 20 m, town B 50 m; a pair across the border uses the larger (50 m).
So A1 neighbours A2 (shared edge), A3 (corner) and B1 (30 m, across the border), and not A4.
"""

import pytest
from shapely.geometry import box

from model.cases import combine
from model.features import build_dataset
from model.spatial import build_adjacency
from model.tests.model_fixtures import CALENDAR, D, L, START, load_town, weather_both

A1, A2, A3, A4, B1 = "0500503001", "0500503002", "0500503003", "0500503004", "0500506001"
MAP = {A1: box(0, 0, 100, 100), A2: box(100, 0, 200, 100), A3: box(-100, 100, 0, 200), A4: box(600, 0, 700, 100), B1: box(-130, 0, -30, 30)}
PEOPLE = {A1: 1000, A2: 2000, A3: 3000, A4: 4000, B1: 5000}
WEEKS = 20
ORIGIN = 12  # the decision week, counted from the first week


@pytest.fixture(scope="module")
def adjacency():
    return build_adjacency(MAP, tolerance_m={D: 20.0, L: 50.0})


def test_the_map_gives_the_neighbours_worked_out_by_hand(adjacency):
    assert adjacency.neighbours(A1) == [A2, A3, B1]
    assert adjacency.neighbours(A2) == [A1]
    assert adjacency.neighbours(A3) == [A1]
    assert adjacency.neighbours(B1) == [A1]
    assert adjacency.neighbours(A4) == []


def rows_for(tmp_path, adjacency, monkeypatch, *, with_town_b: bool):
    from model.tests import model_fixtures
    from model.names import TownNames
    from model.tests.model_fixtures import barangay

    registry = [barangay(code, L if code == B1 else D, people) for code, people in PEOPLE.items()]
    monkeypatch.setattr(model_fixtures, "REGISTRY", registry)
    # A1 reports 1 case a week; A2 reports w cases in week w; A3 always 2; A4 always 100; B1 reports 10 * w.
    cases = {A1: lambda w: 1, A2: lambda w: w, A3: lambda w: 2, A4: lambda w: 100, B1: lambda w: 10 * w}
    a = load_town(tmp_path, D, {(c, START + w): cases[c](w) for c in (A1, A2, A3, A4) for w in range(WEEKS)}, delay=2, name="a.csv")
    data = a
    if with_town_b:
        b = load_town(tmp_path, L, {(B1, START + w): cases[B1](w) for w in range(WEEKS)}, delay=3, name="b.csv")
        data = combine([a, b], CALENDAR)
    rows = build_dataset(data, registry=registry, adjacency=adjacency, weather=weather_both(), calendar=CALENDAR).rows
    return rows[rows.origin == START + ORIGIN].set_index("psgc")


def test_neighbour_rate_by_hand_with_a_cross_border_neighbour_that_reports_later(tmp_path, adjacency, monkeypatch):
    rows = rows_for(tmp_path, adjacency, monkeypatch, with_town_b=True)
    # At week 12, town A (2 weeks late) knows up to week 10; town B (3 weeks late) up to week 9.
    #   A2: weeks 7+8+9+10 = 34          A3: 2+2+2+2 = 8          B1: 10*(6+7+8+9) = 300
    #   A1's neighbours: (34 + 8 + 300) cases / (2000 + 3000 + 5000) people * 1000 = 34.2
    assert rows.loc[A1, "neighbour_rate_4w"] == pytest.approx(34.2) and rows.loc[A1, "neighbour_count"] == 3
    # A2 and A3 see only A1: 4 cases / 1000 people = 4.0
    assert rows.loc[A2, "neighbour_rate_4w"] == pytest.approx(4.0) and rows.loc[A3, "neighbour_rate_4w"] == pytest.approx(4.0)
    # B1 sees only A1, on town A's delay: 4 / 1000 * 1000 = 4.0
    assert rows.loc[B1, "neighbour_rate_4w"] == pytest.approx(4.0) and rows.loc[B1, "neighbour_count"] == 1
    # A4 has no neighbour, so its row is dropped; its 100 cases a week appear in nobody's value
    assert A4 not in rows.index
    # the barangay's own cases never count as a neighbour's
    assert rows.loc[A1, "rate_4w"] == pytest.approx(4.0)


def test_a_neighbour_town_without_data_is_left_out_not_counted_as_zero(tmp_path, adjacency, monkeypatch):
    rows = rows_for(tmp_path, adjacency, monkeypatch, with_town_b=False)
    # only A2 and A3: (34 + 8) / (2000 + 3000) * 1000 = 8.4, and B1's people are not in the denominator
    assert rows.loc[A1, "neighbour_rate_4w"] == pytest.approx(8.4) and rows.loc[A1, "neighbour_count"] == 2
    assert B1 not in rows.index
