import pytest

from model import paths
from model.names import Alias, NameMapper, NameTableError, UnmappedNamesError, load_aliases, name_key
from model.registry import load_registry
from model.tests.fixtures import shared_rows


@pytest.fixture(scope="module")
def mapper() -> NameMapper:
    rows = load_registry(paths.BARANGAYS)
    return NameMapper({b.psgc: b.name for b in rows}, load_aliases(paths.ALIASES))


def test_name_key():
    assert name_key("San Vicente Pequeño") == "sanvicentepequeno"
    assert name_key("  Mi-isi ") == name_key("MI ISI") == "miisi"
    assert name_key("Market Area Pob. ") == "marketareapob"
    assert name_key("") == ""


def test_every_official_name_maps_to_itself(mapper):
    for b in load_registry(paths.BARANGAYS):
        assert mapper.map(b.name) == b.psgc


def test_official_keys_are_unique():
    keys = [name_key(b.name) for b in load_registry(paths.BARANGAYS)]
    assert len(set(keys)) == len(keys) == 54


@pytest.mark.parametrize("row", shared_rows("names.csv"), ids=lambda r: repr(r["input"]))
def test_shared_name_fixture(mapper, row):
    if row["expected_psgc"] == "ERROR":
        with pytest.raises(UnmappedNamesError):
            mapper.map(row["input"])
    else:
        assert mapper.map(row["input"]) == row["expected_psgc"]


def test_map_all_lists_every_unmapped_name_at_once(mapper):
    with pytest.raises(UnmappedNamesError) as err:
        mapper.map_all(["Alcala", "Nowhere", "Sagpon", "Elsewhere", "Nowhere"])
    assert err.value.names == ["Elsewhere", "Nowhere"]
    assert mapper.map_all(["Alcala", "Dist. 1"]) == ["0500503001", "0500503034"]


def test_alias_to_an_unknown_code_is_refused():
    with pytest.raises(NameTableError, match="unknown PSGC"):
        NameMapper({"0500503001": "Alcala"}, [Alias("Old Alcala", "0500503999", "test")])


def test_alias_that_collides_with_another_barangay_is_refused():
    official = {"0500503001": "Alcala", "0500503002": "Alobo"}
    with pytest.raises(NameTableError, match="collides"):
        NameMapper(official, [Alias("ALOBO", "0500503001", "test")])


def test_official_names_with_the_same_key_are_refused():
    with pytest.raises(NameTableError, match="same key"):
        NameMapper({"0500503001": "Mi-isi", "0500503002": "Miisi"})
