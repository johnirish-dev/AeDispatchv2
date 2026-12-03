import pytest

from model import paths
from model.names import Alias, NameMapper, NameTableError, TownNames, UnmappedNamesError, load_aliases, name_key
from model.registry import load_registry
from model.tests.fixtures import shared_rows


DARAGA, LEGAZPI = "0500503000", "0500506000"


@pytest.fixture(scope="module")
def names() -> TownNames:
    return TownNames(load_registry(paths.BARANGAYS), load_aliases(paths.ALIASES))


def test_name_key():
    assert name_key("San Vicente Pequeño") == "sanvicentepequeno"
    assert name_key("  Mi-isi ") == name_key("MI ISI") == "miisi"
    assert name_key("Market Area Pob. ") == "marketareapob"
    assert name_key("") == ""


def test_every_official_name_maps_to_itself_within_its_town(names):
    rows = load_registry(paths.BARANGAYS)
    for b in rows:
        assert names.map(b.name, b.town_psgc) == b.psgc
    for town in names.towns:
        keys = [name_key(b.name) for b in rows if b.town_psgc == town]
        assert len(set(keys)) == len(keys)


@pytest.mark.parametrize("row", shared_rows("names.csv"), ids=lambda r: f"{r['town']}-{r['input']!r}")
def test_shared_name_fixture(names, row):
    if row["expected_psgc"] == "ERROR":
        with pytest.raises(UnmappedNamesError):
            names.map(row["input"], row["town"])
    else:
        assert names.map(row["input"], row["town"]) == row["expected_psgc"]


@pytest.mark.parametrize("shared_name", ["Bagumbayan", "San Roque"])
def test_a_name_used_in_two_towns_is_never_mixed_up(names, shared_name):
    daraga, legazpi = names.map(shared_name, DARAGA), names.map(shared_name, LEGAZPI)
    assert daraga != legazpi and daraga.startswith("0500503") and legazpi.startswith("0500506")
    with pytest.raises(NameTableError, match="without its town"):
        names.lookup(shared_name)


def test_with_one_town_the_town_may_be_left_out():
    rows = [b for b in load_registry(paths.BARANGAYS) if b.town_psgc == DARAGA]
    aliases = [a for a in load_aliases(paths.ALIASES) if a.psgc.startswith("0500503")]
    assert TownNames(rows, aliases).map("Bagumbayan") == "0500503004"


def test_derived_short_forms_follow_the_official_name(names):
    import re

    registry = {b.psgc: b for b in load_registry(paths.BARANGAYS)}
    derived = [a for a in load_aliases(paths.ALIASES) if a.source == "derived from the PSA official name"]
    assert derived
    for a in derived:
        number, short = re.match(r"^Bgy\. (\d+) - (.+)$", registry[a.psgc].name).groups()
        assert a.alias in (short, f"Bgy. {number}", f"Barangay {number}")


def test_map_all_lists_every_unmapped_name_at_once(names):
    mapper = names.of(DARAGA)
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
