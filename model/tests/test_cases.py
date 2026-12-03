import csv

import pytest

from model import paths
from model.cases import CaseDataError, available_week, combine, load_weekly_counts
from model.names import TownNames, load_aliases
from model.registry import load_registry
from model.week_calendar import CalendarError, WeekCalendar

DARAGA, LEGAZPI = "0500503000", "0500506000"
BOTH = load_registry(paths.BARANGAYS)
ALL_NAMES = TownNames(BOTH, load_aliases(paths.ALIASES))
# Most tests below use a registry of one town; the multi-town behaviour has its own section.
REGISTRY = [b for b in BOTH if b.town_psgc == DARAGA]
MAPPER = TownNames(REGISTRY, [a for a in load_aliases(paths.ALIASES) if a.psgc.startswith("0500503")])
CALENDAR = WeekCalendar.load(paths.WEEK_CALENDAR)
NAMES = [b.name for b in REGISTRY]


def write(folder, rows, header=("week", "barangay", "purok", "cases"), name="cases.csv"):
    path = folder / name
    with open(path, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)
    return path


def full_weeks(weeks, cases=0):
    """One row per barangay per week, all with the same count."""
    return [[wk, n, "", cases] for wk in weeks for n in NAMES]


def load(path, **kw):
    kw.setdefault("data_label", "SYNTHETIC")
    return load_weekly_counts(path, registry=REGISTRY, names=MAPPER, calendar=CALENDAR, **kw)


# ---- a good file ---------------------------------------------------------------------------------

def test_loads_a_complete_file_and_summarises_it(tmp_path):
    rows = full_weeks(["2026-W44", "2026-W45"])
    rows[0][3] = 3  # Alcala, 2026-W44
    data = load(write(tmp_path, rows))
    s = data.summary
    assert (s.first_week, s.last_week, s.weeks, s.barangays, s.total_cases) == ("2026-W44", "2026-W45", 2, 54, 3)
    assert (s.mode, s.data_label, s.reporting_delay_weeks, s.reporting_delay_status) == ("complete", "SYNTHETIC", 2, "PROVISIONAL")
    assert "mode complete" in s.describe() and "PROVISIONAL" in s.describe()
    bw = data.barangay_weeks
    assert len(bw) == 108
    assert bw.iloc[0].to_dict() == {"psgc": "0500503001", "week_label": "2026-W44", "cases": 3, "available_week": "2026-W46", "data_label": "SYNTHETIC", "town_psgc": DARAGA}
    assert data.purok_weeks.empty and not s.has_puroks


def test_names_are_matched_through_the_name_table(tmp_path):
    rows = full_weeks(["2026-W45"])
    rows[NAMES.index("Bañadero")][1] = "BANADERO"
    rows[NAMES.index("Ilawod Area Pob.")][1] = "Dist. 2"
    assert load(write(tmp_path, rows)).summary.barangays == 54


def test_purok_rows_are_summed_per_barangay_and_kept(tmp_path):
    rows = [r for r in full_weeks(["2026-W45"]) if r[1] != "Sagpon"]
    rows += [["2026-W45", "Sagpon", "Purok 1", 2], ["2026-W45", "Sagpon", "Purok  2", 1]]
    data = load(write(tmp_path, rows))
    sagpon = data.barangay_weeks[data.barangay_weeks.psgc == "0500503044"]
    assert int(sagpon.cases.iloc[0]) == 3
    assert data.purok_weeks.purok.tolist() == ["Purok 1", "Purok 2"]  # spaces collapsed
    assert data.summary.has_puroks


def test_the_purok_column_may_be_left_out(tmp_path):
    rows = [[wk, n, c] for wk, n, _, c in full_weeks(["2026-W45"])]
    assert load(write(tmp_path, rows, header=("week", "barangay", "cases"))).summary.weeks == 1


def test_a_data_label_column_must_match_the_label_it_is_loaded_as(tmp_path):
    rows = [r + ["SYNTHETIC"] for r in full_weeks(["2026-W45"])]
    path = write(tmp_path, rows, header=("week", "barangay", "purok", "cases", "data_label"))
    assert load(path).summary.data_label == "SYNTHETIC"
    with pytest.raises(CaseDataError, match='data_label "SYNTHETIC" but the file is loaded as REAL'):
        load(path, data_label="REAL")


# ---- missing rows: complete versus sparse ---------------------------------------------------------

def test_complete_mode_refuses_a_missing_barangay_week(tmp_path):
    rows = [r for r in full_weeks(["2026-W44", "2026-W45"]) if not (r[0] == "2026-W45" and r[1] == "Alcala")]
    with pytest.raises(CaseDataError, match="2026-W45: no row for barangay 0500503001"):
        load(write(tmp_path, rows))


def test_complete_mode_refuses_a_missing_week_in_the_middle(tmp_path):
    rows = full_weeks(["2026-W43", "2026-W45"])
    with pytest.raises(CaseDataError, match="2026-W44: no row for barangay"):
        load(write(tmp_path, rows))


def test_sparse_mode_fills_missing_barangay_weeks_with_zero_and_says_so(tmp_path):
    rows = [["2026-W43", "Alcala", "", 2], ["2026-W45", "Sagpon", "", 1]]
    data = load(write(tmp_path, rows), mode="sparse")
    s = data.summary
    assert (s.weeks, s.total_cases, s.mode) == (3, 3, "sparse")
    assert s.filled_zeros == 3 * 54 - 2
    assert len(data.barangay_weeks) == 3 * 54
    assert "sparse" in s.describe() and "set to 0" in s.describe()


def test_mode_and_label_must_be_named_correctly(tmp_path):
    path = write(tmp_path, full_weeks(["2026-W45"]))
    with pytest.raises(ValueError, match="mode"):
        load(path, mode="guess")
    with pytest.raises(ValueError, match="data_label"):
        load(path, data_label="SAMPLE")
    with pytest.raises(ValueError, match="reporting_delay_weeks"):
        load(path, reporting_delay_weeks=-1)


# ---- bad rows stop the load ----------------------------------------------------------------------

def test_every_bad_row_is_listed_and_nothing_is_loaded(tmp_path):
    rows = full_weeks(["2026-W45"])
    rows[0] = ["2026-W45", "Nowhere", "", 1]
    rows[1] = ["2026-W99", "Alobo", "", 1]
    rows[2] = ["2026-W45", "Anislag", "", -1]
    rows[3] = ["2026-W45", "Bagumbayan", "", "1.5"]
    rows[4] = ["2026-11-05", "Balinad", "", 1]
    with pytest.raises(CaseDataError) as err:
        load(write(tmp_path, rows))
    text = "\n".join(err.value.problems)
    assert 'barangay "Nowhere" does not match' in text
    assert 'week "2026-W99" is not in the week calendar' in text
    assert 'cases "-1" must be a whole number' in text
    assert 'cases "1.5" must be a whole number' in text
    assert 'week "2026-11-05" is not in the week calendar' in text


def test_duplicate_rows_are_refused(tmp_path):
    rows = full_weeks(["2026-W45"]) + [["2026-W45", "ALCALA", "", 0]]
    with pytest.raises(CaseDataError, match="appears more than once"):
        load(write(tmp_path, rows))


def test_duplicate_purok_rows_are_refused(tmp_path):
    rows = [r for r in full_weeks(["2026-W45"]) if r[1] != "Sagpon"]
    rows += [["2026-W45", "Sagpon", "Purok 1", 2], ["2026-W45", "Sagpon", "purok 1", 1]]
    with pytest.raises(CaseDataError, match="appears more than once"):
        load(write(tmp_path, rows))


def test_a_barangay_total_next_to_purok_rows_is_refused(tmp_path):
    rows = full_weeks(["2026-W45"]) + [["2026-W45", "Sagpon", "Purok 1", 2]]
    with pytest.raises(CaseDataError, match="counted twice"):
        load(write(tmp_path, rows))


def test_wrong_or_missing_columns_are_refused(tmp_path):
    with pytest.raises(CaseDataError, match="missing column"):
        load(write(tmp_path, [["2026-W45", "Alcala", 1]], header=("week", "barangay", "count")))
    with pytest.raises(CaseDataError, match="unknown column"):
        load(write(tmp_path, [["2026-W45", "Alcala", 1, "x"]], header=("week", "barangay", "cases", "age")))


def test_an_empty_file_is_refused(tmp_path):
    with pytest.raises(CaseDataError, match="no rows"):
        load(write(tmp_path, []))


# ---- reporting delay ----------------------------------------------------------------------------------

@pytest.mark.parametrize(
    "week, delay, expected",
    [
        ("2026-W45", 0, "2026-W45"),
        ("2026-W45", 2, "2026-W47"),
        ("2026-W52", 1, "2026-W53"),  # 2026 has 53 weeks
        ("2026-W52", 2, "2027-W01"),
        ("2026-W53", 2, "2027-W02"),
        ("2020-W52", 2, "2021-W01"),  # 2020 also has 53 weeks
        ("2025-W52", 1, "2026-W01"),  # 2025 has 52
        ("2025-W51", 3, "2026-W02"),
    ],
)
def test_available_week_counts_calendar_weeks(week, delay, expected):
    assert available_week(CALENDAR, week, delay) == expected


def test_available_week_past_the_calendar_end_is_an_error(tmp_path):
    with pytest.raises(CalendarError, match="past the end"):
        available_week(CALENDAR, "2030-W52", 1)
    with pytest.raises(CaseDataError, match="past the end"):
        load(write(tmp_path, full_weeks(["2030-W52"])), reporting_delay_weeks=1)


@pytest.mark.parametrize("delay", [0, 1, 2, 3])
def test_the_delay_is_applied_to_every_row(tmp_path, delay):
    data = load(write(tmp_path, full_weeks(["2026-W52", "2026-W53"])), reporting_delay_weeks=delay)
    pairs = set(zip(data.barangay_weeks.week_label, data.barangay_weeks.available_week))
    assert pairs == {(w, available_week(CALENDAR, w, delay)) for w in ("2026-W52", "2026-W53")}
    assert data.summary.reporting_delay_weeks == delay


# ---- more than one town -------------------------------------------------------------------------

def town_rows(town, weeks, cases=0, *, column=True):
    mine = [b for b in BOTH if b.town_psgc == town]
    return [[wk, *([mine[0].town] if column else []), b.name, cases] for wk in weeks for b in mine]


TOWN_HEADER = ("week", "municipality", "barangay", "cases")
PLAIN_HEADER = ("week", "barangay", "cases")


def load_both(path, **kw):
    kw.setdefault("data_label", "SYNTHETIC")
    return load_weekly_counts(path, registry=BOTH, names=ALL_NAMES, calendar=CALENDAR, **kw)


@pytest.mark.parametrize("town, size", [(DARAGA, 54), (LEGAZPI, 70)])
@pytest.mark.parametrize("mode", ["complete", "sparse"])
def test_a_file_for_one_town_never_fills_the_other_with_zeros(tmp_path, town, size, mode):
    data = load_both(write(tmp_path, town_rows(town, ["2026-W44", "2026-W45"], 1), header=TOWN_HEADER), mode=mode)
    assert set(data.barangay_weeks.town_psgc) == {town}
    assert len(data.barangay_weeks) == 2 * size and data.summary.barangays == size and data.summary.filled_zeros == 0
    assert data.summary.towns == ((town, "2026-W44", "2026-W45"),)


def test_a_file_without_a_town_column_needs_the_town_named(tmp_path):
    path = write(tmp_path, town_rows(LEGAZPI, ["2026-W45"], column=False), header=PLAIN_HEADER)
    with pytest.raises(CaseDataError, match="which town"):
        load_both(path)
    with pytest.raises(CaseDataError, match="which town"):
        load_both(path, towns=[DARAGA, LEGAZPI])
    assert load_both(path, towns=[LEGAZPI]).summary.barangays == 70
    with pytest.raises(CaseDataError, match="does not match any barangay or alias of Daraga"):
        load_both(path, towns=[DARAGA])
    with pytest.raises(ValueError, match="town codes"):
        load_both(path, towns=["0500501000"])


def test_both_towns_in_one_file_each_keep_their_own_range(tmp_path):
    rows = town_rows(DARAGA, ["2026-W43", "2026-W44", "2026-W45"]) + town_rows(LEGAZPI, ["2026-W45", "2026-W46"])
    data = load_both(write(tmp_path, rows, header=TOWN_HEADER))
    assert data.summary.towns == ((DARAGA, "2026-W43", "2026-W45"), (LEGAZPI, "2026-W45", "2026-W46"))
    assert len(data.barangay_weeks) == 3 * 54 + 2 * 70
    assert (data.summary.first_week, data.summary.last_week, data.summary.weeks) == ("2026-W43", "2026-W46", 4)


def test_the_same_name_in_two_towns_goes_to_the_right_one(tmp_path):
    rows = [["2026-W45", "Daraga", "Bagumbayan", 5], ["2026-W45", "Legazpi", "Bagumbayan", 7]]
    data = load_both(write(tmp_path, rows, header=TOWN_HEADER), mode="sparse").barangay_weeks
    counted = data[data.cases > 0].set_index("psgc").cases.to_dict()
    assert counted == {"0500503004": 5, "0500506042": 7}


def test_town_problems_stop_the_load(tmp_path):
    rows = town_rows(DARAGA, ["2026-W45"])
    rows[0][1] = "Camalig"
    rows[1][1] = ""
    with pytest.raises(CaseDataError) as err:
        load_both(write(tmp_path, rows, header=TOWN_HEADER))
    assert sum("is not a town in towns.csv" in p for p in err.value.problems) == 2
    path = write(tmp_path, town_rows(DARAGA, ["2026-W45"]), header=TOWN_HEADER)
    with pytest.raises(CaseDataError, match="which this load does not declare"):
        load_both(path, towns=[LEGAZPI])
    with pytest.raises(CaseDataError, match="City of Legazpi: declared, but the file has no rows"):
        load_both(path, towns=[DARAGA, LEGAZPI])


def test_two_files_with_different_ranges_and_delays_are_combined_without_inventing_rows(tmp_path):
    d = load_both(write(tmp_path, town_rows(DARAGA, ["2026-W44", "2026-W45"], 1), header=TOWN_HEADER, name="d.csv"), reporting_delay_weeks=1)
    l = load_both(write(tmp_path, town_rows(LEGAZPI, ["2026-W45"], 2), header=TOWN_HEADER, name="l.csv"), reporting_delay_weeks=3, mode="sparse")
    both = combine([d, l], CALENDAR)
    s = both.summary
    assert len(both.barangay_weeks) == 2 * 54 + 70 and s.total_cases == 108 + 140
    assert (s.mode, s.reporting_delay_weeks) == ("mixed", None) and "differs by file" in s.describe()
    w45 = both.barangay_weeks[both.barangay_weeks.week_label == "2026-W45"]
    assert dict(zip(w45.town_psgc, w45.available_week)) == {DARAGA: "2026-W46", LEGAZPI: "2026-W48"}
    with pytest.raises(CaseDataError, match="in more than one file"):
        combine([d, d], CALENDAR)
    real = load_both(write(tmp_path, town_rows(LEGAZPI, ["2026-W45"]), header=TOWN_HEADER, name="r.csv"), data_label="REAL")
    with pytest.raises(CaseDataError, match="REAL and SYNTHETIC"):
        combine([d, real], CALENDAR)
