"""data/registry/barangay_puroks.csv: optional counts, each with its source."""

import pytest

from model import paths
from model.puroks import load_purok_counts, purok_key
from model.registry import load_registry


def test_the_file_lists_every_barangay_once_and_loads():
    lines = paths.PUROK_COUNTS.read_text(encoding="utf-8").splitlines()[1:]
    assert [line.split(",")[0] for line in lines] == [b.psgc for b in load_registry(paths.BARANGAYS)]
    assert set(load_purok_counts()) <= {line.split(",")[0] for line in lines}


def test_a_count_needs_its_source(tmp_path):
    file = tmp_path / "barangay_puroks.csv"
    file.write_text("psgc,name,purok_count,source\n0500503001,Alcala,7,barangay office\n0500503002,Alobo,,\n", encoding="utf-8")
    assert load_purok_counts(file) == {"0500503001": 7}
    for bad in ("0500503001,Alcala,7,", "0500503001,Alcala,,barangay office", "0500503001,Alcala,0,office", "5,Alcala,,"):
        file.write_text("psgc,name,purok_count,source\n" + bad + "\n", encoding="utf-8")
        with pytest.raises(ValueError):
            load_purok_counts(file)


def test_a_name_is_grouped_without_letter_case_or_extra_spaces_only():
    assert {purok_key(n) for n in ("Purok 1", " PUROK  1 ", "purok\t1")} == {"purok 1"}
    assert purok_key("1") != purok_key("Purok 1")
