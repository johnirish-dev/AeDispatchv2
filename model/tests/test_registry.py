import csv

import pytest

from model import paths
from model.registry import (
    RegistryError, build_registry, join_sources, load_registry, pad_psgc, read_areas, read_census, read_centroids, write_registry,
)
from model.tests.fixtures import write_sources

TWO = [("500503001", "Alcala", 1_463_068, 3190), ("500503006", "Bañadero", 1_693_391, 1754)]


def join(folder, rows=TWO, census=None, expected=2, total=None):
    c, b, x = write_sources(folder, rows, census=census)
    return join_sources(read_centroids(c), read_areas(b), read_census(x), expected_count=expected, expected_population=total)


# ---- the committed registry --------------------------------------------------------------------

def test_committed_registry_has_54_barangays_with_10_digit_unique_codes():
    rows = load_registry(paths.BARANGAYS)
    codes = [b.psgc for b in rows]
    assert len(rows) == 54
    assert len(set(codes)) == 54
    assert all(len(c) == 10 and c.isdigit() and c.startswith("0500503") for c in codes)


def test_committed_registry_totals():
    rows = load_registry(paths.BARANGAYS)
    assert sum(b.population for b in rows) == 133_893
    assert {b.population_year for b in rows} == {2020}
    assert all(b.population > 0 and b.area_km2 > 0 for b in rows)
    assert all("PSA 2020" in b.population_source and "area_crs" in b.area_source for b in rows)


def test_psgc_keeps_its_leading_zero_in_the_file():
    with open(paths.BARANGAYS, encoding="utf-8", newline="") as f:
        first = next(csv.DictReader(f))
    assert first["psgc"] == "0500503001"
    assert load_registry(paths.BARANGAYS)[0].psgc == "0500503001"


@pytest.mark.skipif(
    not (paths.CENSUS.exists() and paths.BOUNDARIES.exists() and paths.CENTROIDS.exists()),
    reason="raw source files are not in data/, so the registry cannot be rebuilt here",
)
def test_rebuilding_from_the_raw_sources_gives_the_committed_file(tmp_path):
    out = tmp_path / "barangays.csv"
    write_registry(build_registry(paths.CENTROIDS, paths.BOUNDARIES, paths.CENSUS), out)
    assert out.read_text(encoding="utf-8") == paths.BARANGAYS.read_text(encoding="utf-8")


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
