import csv
from dataclasses import replace

import pytest

from model import paths
from model.registry import (
    RegistryError, build_registry, join_sources, load_registry, pad_psgc, read_areas, read_census, read_centroids, write_registry,
)
from model.towns import TownError, load_towns, match_town, town_of
from model.tests.fixtures import write_sources

TWO = [("500503001", "Alcala", 1_463_068, 3190), ("500503006", "Bañadero", 1_693_391, 1754)]
DARAGA, LEGAZPI = "0500503000", "0500506000"
TOWNS = load_towns()


def join(folder, rows=TWO, census=None, expected=2, total=None):
    c, b, x = write_sources(folder, rows, census=census)
    return join_sources(read_centroids(c), read_areas(b), read_census(x, DARAGA), expected_count=expected, expected_population=total)


# ---- the town list ------------------------------------------------------------------------------

def test_the_town_list_has_the_confirmed_counts_and_team_visit_ceiling():
    assert [(t.psgc, t.expected_barangays, t.expected_population) for t in TOWNS] == [(DARAGA, 54, 133_893), (LEGAZPI, 70, 209_533)]
    assert all("Table 5" in t.expected_source and "psa.gov.ph" in t.expected_source for t in TOWNS)
    assert [(t.team_visits_per_week_max, t.team_visits_status) for t in TOWNS] == [(5, "PROVISIONAL"), (5, "assumed, not confirmed")]
    for t in TOWNS:
        assert t.boundary_path().exists()  # also checks the SHA-256


def test_town_names_are_matched_or_refused():
    assert match_town("Daraga", TOWNS) == match_town("daraga (locsin)", TOWNS) == DARAGA
    assert match_town("Legazpi City", TOWNS) == match_town("City of Legazpi", TOWNS) == match_town(LEGAZPI, TOWNS) == LEGAZPI
    for bad in ("", "Camalig", "Albay"):
        with pytest.raises(TownError):
            match_town(bad, TOWNS)
    assert town_of("0500506042") == LEGAZPI


# ---- the committed registry --------------------------------------------------------------------

def test_every_town_has_its_barangays_and_population():
    rows = load_registry(paths.BARANGAYS)
    codes = [b.psgc for b in rows]
    assert len(codes) == len(set(codes)) == sum(t.expected_barangays for t in TOWNS)
    assert all(len(c) == 10 and c.isdigit() for c in codes)
    for town in TOWNS:
        mine = [b for b in rows if b.town_psgc == town.psgc]
        assert len(mine) == town.expected_barangays and sum(b.population for b in mine) == town.expected_population
        assert all(town_of(b.psgc) == town.psgc and b.town == town.name for b in mine)
    assert {b.population_year for b in rows} == {2020}
    assert all(b.population > 0 and b.area_km2 > 0 for b in rows)


def test_computed_centroids_equal_the_original_daraga_centroid_file():
    original = read_centroids(paths.CENTROIDS)
    mine = {b.psgc: b for b in load_registry(paths.BARANGAYS) if b.town_psgc == DARAGA}
    assert set(original) == set(mine)
    for code, row in original.items():
        assert (f"{mine[code].lat:.5f}", f"{mine[code].lon:.5f}") == (f"{float(row['lat']):.5f}", f"{float(row['lon']):.5f}")


def test_psgc_keeps_its_leading_zero_in_the_file():
    with open(paths.BARANGAYS, encoding="utf-8", newline="") as f:
        first = next(csv.DictReader(f))
    assert first["psgc"] == "0500503001" and first["town_psgc"] == DARAGA


@pytest.mark.skipif(not paths.CENSUS.exists(), reason="the census workbook is not in data/, so the registry cannot be rebuilt here")
def test_rebuilding_from_the_raw_sources_gives_the_committed_file(tmp_path):
    out = tmp_path / "barangays.csv"
    write_registry(build_registry(paths.CENSUS), out)
    assert out.read_text(encoding="utf-8") == paths.BARANGAYS.read_text(encoding="utf-8")


@pytest.mark.parametrize("town", TOWNS, ids=lambda t: t.name)
def test_a_registry_of_one_town_loads(tmp_path, town):
    only = tmp_path / "barangays.csv"
    write_registry([b for b in load_registry(paths.BARANGAYS) if b.town_psgc == town.psgc], only)
    assert len(load_registry(only, [town])) == town.expected_barangays


def test_a_town_with_the_wrong_count_or_total_is_refused(tmp_path):
    rows = load_registry(paths.BARANGAYS)
    short = tmp_path / "short.csv"
    write_registry(rows[:-1], short)
    with pytest.raises(RegistryError, match="City of Legazpi: 69 barangays, expected 70"):
        load_registry(short)
    changed = tmp_path / "changed.csv"
    write_registry([replace(rows[0], population=rows[0].population + 1), *rows[1:]], changed)
    with pytest.raises(RegistryError, match="Daraga: total population 133,894, expected 133,893"):
        load_registry(changed)
    with pytest.raises(RegistryError, match="not in towns.csv"):
        load_registry(paths.BARANGAYS, [TOWNS[0]])


# ---- the build on small made-up sources -----------------------------------------------------------

def test_pad_psgc():
    assert pad_psgc("500503001") == "0500503001"
    assert pad_psgc("0500503001") == "0500503001"
    with pytest.raises(ValueError):
        pad_psgc("PH0500503001")


def test_joins_the_three_sources(tmp_path):
    rows = join(tmp_path)
    assert [(b.psgc, b.name, b.population) for b in rows] == [("0500503001", "Alcala", 3190), ("0500503006", "Bañadero", 1754)]
    assert rows[0].area_km2 == pytest.approx(1.463068)


def test_trailing_space_in_the_census_name_is_not_a_mismatch(tmp_path):
    census = [["0500503001", "PH0500503001", "Daraga", "Alcala ", "PH500503001", "3190"],
              ["0500503006", "PH0500503006", "Daraga", "Bañadero", "PH500503006", "1754"]]
    assert len(join(tmp_path, census=census)) == 2


def test_a_name_that_differs_stops_the_build(tmp_path):
    census = [["0500503001", "PH0500503001", "Daraga", "Alcala", "PH500503001", "3190"],
              ["0500503006", "PH0500503006", "Daraga", "Banadero", "PH500503006", "1754"]]
    with pytest.raises(RegistryError, match="names differ"):
        join(tmp_path, census=census)


def test_a_pcode_that_disagrees_with_the_psgc_stops_the_build(tmp_path):
    census = [["0500503001", "PH0500503002", "Daraga", "Alcala", "PH500503001", "3190"],
              ["0500503006", "PH0500503006", "Daraga", "Bañadero", "PH500503006", "1754"]]
    with pytest.raises(RegistryError, match="does not match"):
        join(tmp_path, census=census)


@pytest.mark.parametrize("population", ["", "0", "12.5", "n/a"])
def test_a_missing_or_bad_population_stops_the_build(tmp_path, population):
    census = [["0500503001", "PH0500503001", "Daraga", "Alcala", "PH500503001", population],
              ["0500503006", "PH0500503006", "Daraga", "Bañadero", "PH500503006", "1754"]]
    with pytest.raises(RegistryError, match="usable population"):
        join(tmp_path, census=census)


def test_a_barangay_missing_from_the_census_stops_the_build(tmp_path):
    census = [["0500503001", "PH0500503001", "Daraga", "Alcala", "PH500503001", "3190"]]
    with pytest.raises(RegistryError) as err:
        join(tmp_path, census=census)
    assert any("0500503006 is missing from: census" in p for p in err.value.problems)


def test_an_extra_barangay_in_the_census_stops_the_build(tmp_path):
    census = [["0500503001", "PH0500503001", "Daraga", "Alcala", "PH500503001", "3190"],
              ["0500503006", "PH0500503006", "Daraga", "Bañadero", "PH500503006", "1754"],
              ["0500503099", "PH0500503099", "Daraga", "Extra", "PH500503099", "10"]]
    with pytest.raises(RegistryError, match="0500503099 is missing from: centroids, boundaries"):
        join(tmp_path, census=census)


def test_a_duplicate_census_code_stops_the_build(tmp_path):
    census = [["0500503001", "PH0500503001", "Daraga", "Alcala", "PH500503001", "3190"],
              ["0500503001", "PH0500503001", "Daraga", "Alcala", "PH500503001", "3190"],
              ["0500503006", "PH0500503006", "Daraga", "Bañadero", "PH500503006", "1754"]]
    with pytest.raises(RegistryError, match="appears twice"):
        join(tmp_path, census=census)


def test_a_population_total_that_differs_stops_the_build(tmp_path):
    with pytest.raises(RegistryError, match="total population is 4,944, expected 133,893"):
        join(tmp_path, total=133_893)
    assert len(join(tmp_path, total=4_944)) == 2


def test_the_wrong_number_of_barangays_stops_the_build(tmp_path):
    with pytest.raises(RegistryError, match="expected 54"):
        join(tmp_path, expected=54)


def test_rows_of_other_municipalities_are_ignored_and_bgy_code_is_never_used(tmp_path):
    census = [["0500503001", "PH0500503001", "Daraga", "Alcala", "PH999999999", "3190"],
              ["0500503006", "PH0500503006", "Daraga", "Bañadero", "", "1754"],
              ["0500501001", "PH0500501001", "Bacacay", "Elsewhere", "PH500501001", "100"]]
    assert len(join(tmp_path, census=census)) == 2


def test_a_broken_registry_file_is_refused(tmp_path):
    rows = load_registry(paths.BARANGAYS)
    bad = tmp_path / "barangays.csv"
    write_registry(rows, bad)
    text = bad.read_text(encoding="utf-8").replace("0500503001,", "500503001,", 1)
    bad.write_text(text, encoding="utf-8")
    with pytest.raises(RegistryError, match="not a 10-digit PSGC"):
        load_registry(bad)
