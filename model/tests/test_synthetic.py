import pytest

from model import paths
from model.cases import load_weekly_counts
from model.names import TownNames, load_aliases
from model.registry import load_registry
from model.spatial import load_adjacency
from model.synthetic_demo import DEMO, LAST_WEEK, generate_demo, origin_of, steps_from, output_path as demo_path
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


# ---- the demo outbreak -------------------------------------------------------------------------------------

def test_the_demo_file_is_labelled_synthetic_and_regenerates_exactly(tmp_path):
    rows = generate_demo(REGISTRY, CALENDAR)
    assert {r[5] for r in rows} == {"SYNTHETIC"}
    assert "DEMO" in demo_path().name and "SYNTHETIC" in demo_path().name
    out = tmp_path / "demo.csv"
    write_rows(rows, out)
    assert out.read_bytes() == demo_path().read_bytes()


def test_the_demo_outbreak_reaches_each_barangay_in_order_of_its_distance_from_the_first():
    base = generate(REGISTRY, CALENDAR, last_week=LAST_WEEK)
    rows = generate_demo(REGISTRY, CALENDAR)
    assert len(base) == len(rows)
    added = {}  # barangay -> {week index: cases the outbreak added}
    for a, b in zip(base, rows):
        assert a[:4] == b[:4]
        if b[4] != a[4]:
            added.setdefault((b[1], b[2]), {}).setdefault(CALENDAR.index(b[0]), 0)
            added[(b[1], b[2])][CALENDAR.index(b[0])] += b[4] - a[4]
    adjacency = load_adjacency(paths.ADJACENCY, REGISTRY)
    for town in sorted({b.town_psgc for b in REGISTRY}):
        mine = [b for b in REGISTRY if b.town_psgc == town]
        first = origin_of(REGISTRY, town)
        steps = steps_from(adjacency.restrict([b.psgc for b in mine]), first.psgc)
        centre = {}  # step -> the cases' average week, over the barangays of that step
        for b in mine:
            weeks = added.get((b.town, b.name))
            if steps.get(b.psgc) is None or steps[b.psgc] > DEMO["last_step"] or not weeks:
                continue
            centre.setdefault(steps[b.psgc], []).append(sum(w * c for w, c in weeks.items()) / sum(weeks.values()))
        means = [sum(v) / len(v) for _, v in sorted(centre.items())]
        assert len(means) >= 4 and means == sorted(means)  # further away, later, on average (a made-up outbreak: only the trend is claimed)
        assert sum(added[(first.town, first.name)].values()) >= 40  # a clear outbreak where it starts


def test_the_demo_file_stops_at_the_last_week_the_stored_weather_can_score():
    rows = generate_demo(REGISTRY, CALENDAR)
    assert max(r[0] for r in rows) == LAST_WEEK == "2026-W47"
