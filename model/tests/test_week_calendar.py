from dataclasses import replace
from datetime import date, timedelta

import pytest

from model import paths
from model.tests.fixtures import shared_rows
from model.week_calendar import STATUS, CalendarError, Week, WeekCalendar, build_calendar, check_calendar


@pytest.fixture(scope="module")
def calendar() -> WeekCalendar:
    return WeekCalendar.load(paths.WEEK_CALENDAR)


def test_the_stored_table_has_no_gaps_or_overlaps_and_every_week_is_seven_days(calendar):
    weeks = calendar.weeks
    for a, b in zip(weeks, weeks[1:]):
        assert b.start == a.end + timedelta(days=1)
    assert all((w.end - w.start).days == 6 for w in weeks)
    assert all(w.start.weekday() == 0 for w in weeks)  # Monday


def test_every_week_is_marked_provisional(calendar):
    assert {w.status for w in calendar.weeks} == {STATUS} == {"PROVISIONAL"}


def test_the_stored_table_is_what_the_builder_makes(calendar):
    assert calendar.weeks == build_calendar()


@pytest.mark.parametrize("row", shared_rows("calendar.csv"), ids=lambda r: r["date"])
def test_shared_calendar_fixture(calendar, row):
    day = date.fromisoformat(row["date"])
    if row["expected_week"] == "ERROR":
        with pytest.raises(CalendarError, match="outside"):
            calendar.week_of(day)
    else:
        assert calendar.week_of(day).label == row["expected_week"]


def test_looks_weeks_up_by_label(calendar):
    assert calendar.week("2026-W45").start == date(2026, 11, 2)
    with pytest.raises(CalendarError):
        calendar.week("2026-W54")


def test_a_broken_table_is_refused():
    weeks = build_calendar(2026, 2026)
    with pytest.raises(CalendarError, match="gap or overlap"):
        check_calendar(weeks[:3] + weeks[4:])
    with pytest.raises(CalendarError, match="not 7 days"):
        check_calendar([replace(weeks[0], end=weeks[0].end + timedelta(days=1))] + weeks[1:])
    with pytest.raises(CalendarError, match="twice"):
        check_calendar([weeks[0], Week(weeks[0].label, weeks[1].start, weeks[1].end, STATUS)])
