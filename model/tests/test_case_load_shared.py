"""The Python case loader is the reference for the app's: both must give tests/fixtures/shared/case_load.json."""

import json

import pytest

from model import paths
from model.cases import CaseDataError, load_weekly_counts
from model.names import TownNames, load_aliases
from model.registry import load_registry
from model.towns import load_towns
from model.week_calendar import WeekCalendar

FIXTURE = json.loads((paths.ROOT / "tests" / "fixtures" / "shared" / "case_load.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=[c["title"] for c in FIXTURE["cases"]])
def test_the_loader_gives_what_the_shared_fixture_says(case, tmp_path):
    registry = load_registry(paths.BARANGAYS, load_towns())
    path = tmp_path / "file.csv"
    path.write_text(case["text"].replace("\t", ","), encoding="utf-8", newline="")

    def load():
        return load_weekly_counts(
            path, registry=registry, names=TownNames(registry, load_aliases(paths.ALIASES)), calendar=WeekCalendar.load(paths.WEEK_CALENDAR),
            data_label=FIXTURE["data_label"], towns=[FIXTURE["town"]], mode="sparse" if case["missing_rows"] == "zero" else "complete")

    expected = case["expected"]
    if "problems" in expected:
        with pytest.raises(CaseDataError) as e:
            load()
        assert len(e.value.problems) == expected["problems"]
        return
    data = load()
    frame = data.barangay_weeks
    assert (data.summary.first_week, data.summary.last_week) == (expected["first_week"], expected["last_week"])
    assert (data.summary.rows_in_file, data.summary.filled_zeros, data.summary.total_cases, len(frame)) == (
        expected["rows_in_file"], expected["filled_zeros"], expected["total_cases"], expected["barangay_weeks"])
    assert [[r.psgc, r.week_label, int(r.cases)] for r in frame.itertuples() if r.cases] == expected["nonzero"]
    assert [[r.psgc, r.week_label, r.purok, int(r.cases)] for r in data.purok_weeks.itertuples()] == expected["puroks"]
