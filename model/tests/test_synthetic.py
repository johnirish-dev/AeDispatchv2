import pytest

from model import paths
from model.cases import load_weekly_counts
from model.names import TownNames, load_aliases
from model.registry import load_registry
from model.synthetic import COLUMNS, FIRST_WEEK, SETTINGS, generate, output_path, write_rows
from model.week_calendar import WeekCalendar

REGISTRY = load_registry(paths.BARANGAYS)
MAPPER = TownNames(REGISTRY, load_aliases(paths.ALIASES))
CALENDAR = WeekCalendar.load(paths.WEEK_CALENDAR)
COMMITTED = output_path(FIRST_WEEK, "2026-W48")


def test_same_seed_gives_the_same_rows():
    a = generate(REGISTRY, CALENDAR, first_week="2024-W01", last_week="2024-W20")
    b = generate(REGISTRY, CALENDAR, first_week="2024-W01", last_week="2024-W20")
    assert a == b
    c = generate(REGISTRY, CALENDAR, first_week="2024-W01", last_week="2024-W20", settings={**SETTINGS, "seed": 1})
    assert a != c


def test_every_row_is_labelled_synthetic_with_whole_non_negative_counts():
    rows = generate(REGISTRY, CALENDAR, first_week="2024-W01", last_week="2024-W10")
    assert {r[5] for r in rows} == {"SYNTHETIC"}
    assert all(isinstance(r[4], int) and r[4] >= 0 for r in rows)
    assert {r[1] for r in rows} == {b.town for b in REGISTRY}


def test_the_output_loads_in_complete_mode(tmp_path):
    path = tmp_path / "SYNTHETIC_test.csv"
    write_rows(generate(REGISTRY, CALENDAR, first_week="2025-W50", last_week="2026-W03"), path)
    data = load_weekly_counts(path, registry=REGISTRY, names=MAPPER, calendar=CALENDAR, data_label="SYNTHETIC")
    assert data.summary.weeks == 6  # 2025 has 52 weeks: W50, W51, W52, then 2026-W01 to W03
    assert data.summary.barangays == len(REGISTRY)
    assert data.summary.has_puroks


def test_the_committed_file_is_labelled_and_regenerates_exactly(tmp_path):
    assert COMMITTED.name.startswith("SYNTHETIC_")
    text = COMMITTED.read_text(encoding="utf-8")
    assert text.splitlines()[0] == ",".join(COLUMNS)
    assert all(line.endswith(",SYNTHETIC") for line in text.splitlines()[1:])
    again = tmp_path / COMMITTED.name
    write_rows(generate(REGISTRY, CALENDAR, last_week="2026-W48"), again)
    assert again.read_text(encoding="utf-8") == text


def test_the_committed_file_covers_2019_to_the_last_complete_week_and_loads():
    data = load_weekly_counts(COMMITTED, registry=REGISTRY, names=MAPPER, calendar=CALENDAR, data_label="SYNTHETIC")
    assert (data.summary.first_week, data.summary.last_week, data.summary.weeks) == ("2019-W01", "2026-W48", 413)
    with pytest.raises(Exception, match="loaded as REAL"):
        load_weekly_counts(COMMITTED, registry=REGISTRY, names=MAPPER, calendar=CALENDAR, data_label="REAL")


def test_the_file_name_names_no_town():
    assert COMMITTED.name == "SYNTHETIC_weekly_cases_2019-W01_to_2026-W48.csv"


@pytest.mark.parametrize("town", sorted({b.town_psgc for b in REGISTRY}))
def test_it_works_for_a_registry_of_one_town(town):
    only = [b for b in REGISTRY if b.town_psgc == town]
    rows = generate(only, CALENDAR, first_week="2025-W01", last_week="2025-W04")
    assert {r[1] for r in rows} == {only[0].town}
    assert len({(r[0], r[2]) for r in rows}) == 4 * len(only)
    assert len({r[2] for r in rows if r[3]}) == SETTINGS["purok_barangays"]
