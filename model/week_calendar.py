"""The week calendar: one table that says which week every date belongs to.

PROVISIONAL. The health office has not yet confirmed how its morbidity week is
defined. Until it does, weeks run Monday to Sunday and are labelled like ISO 8601
weeks ("2026-W45"). To change the definition, change `build_calendar` (or replace
data/registry/week_calendar.csv) and rebuild: Python and TypeScript both read the
table and never compute weeks by formula.
"""

from __future__ import annotations

import bisect
import csv
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

STATUS = "PROVISIONAL"
RULE = "Monday-to-Sunday weeks labelled as ISO 8601 weeks; not yet confirmed by the health office"
COLUMNS = ["week_label", "week_start", "week_end", "status", "rule"]

# The range the table covers. Wide enough for any case history the health office is likely to have.
FIRST_YEAR = 2010
LAST_YEAR = 2030


class CalendarError(ValueError):
    """The calendar table is broken, or a date lies outside it."""


@dataclass(frozen=True)
class Week:
    label: str
    start: date
    end: date
    status: str


def build_calendar(first_year: int = FIRST_YEAR, last_year: int = LAST_YEAR) -> list[Week]:
    """Every week from week 1 of `first_year` to the last week of `last_year` (week-numbering years)."""
    start = date.fromisocalendar(first_year, 1, 1)
    stop = date.fromisocalendar(last_year + 1, 1, 1)
    weeks = []
    while start < stop:
        year, week, _ = start.isocalendar()
        weeks.append(Week(f"{year}-W{week:02d}", start, start + timedelta(days=6), STATUS))
        start += timedelta(days=7)
    return weeks


def write_calendar(weeks: list[Week], path: str | Path) -> None:
    with open(path, "w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(COLUMNS)
        for w in weeks:
            writer.writerow([w.label, w.start.isoformat(), w.end.isoformat(), w.status, RULE])


class WeekCalendar:
    def __init__(self, weeks: list[Week]):
        check_calendar(weeks)
        self.weeks = weeks
        self._starts = [w.start for w in weeks]
        self._by_label = {w.label: w for w in weeks}
        self._index = {w.label: i for i, w in enumerate(weeks)}

    @classmethod
    def load(cls, path: str | Path) -> "WeekCalendar":
        with open(path, encoding="utf-8", newline="") as f:
            reader = csv.DictReader(f)
            if reader.fieldnames != COLUMNS:
                raise CalendarError(f"{path}: expected the columns {','.join(COLUMNS)}, found {reader.fieldnames}")
            weeks = [
                Week(r["week_label"], date.fromisoformat(r["week_start"]), date.fromisoformat(r["week_end"]), r["status"])
                for r in reader
            ]
        return cls(weeks)

    def week_of(self, day: date) -> Week:
        i = bisect.bisect_right(self._starts, day) - 1
        if i < 0 or day > self.weeks[i].end:
            raise CalendarError(f"{day.isoformat()} is outside the week calendar ({self.weeks[0].start} to {self.weeks[-1].end}).")
        return self.weeks[i]

    def index(self, label: str) -> int:
        """The position of a week in the table, for counting weeks forward or back."""
        try:
            return self._index[label]
        except KeyError:
            raise CalendarError(f'"{label}" is not a week in the calendar.') from None

    def week(self, label: str) -> Week:
        try:
            return self._by_label[label]
        except KeyError:
            raise CalendarError(f'"{label}" is not a week in the calendar.') from None


def check_calendar(weeks: list[Week]) -> None:
    """Raises if the weeks are not one unbroken run of 7-day weeks with unique labels."""
    problems = []
    if not weeks:
        problems.append("the calendar is empty")
    labels = [w.label for w in weeks]
    if len(set(labels)) != len(labels):
        problems.append("a week label appears twice")
    for w in weeks:
        if (w.end - w.start).days != 6:
            problems.append(f"{w.label} is not 7 days long")
    for a, b in zip(weeks, weeks[1:]):
        if b.start != a.end + timedelta(days=1):
            problems.append(f"gap or overlap between {a.label} and {b.label}")
    if problems:
        raise CalendarError("The week calendar is broken: " + "; ".join(problems[:10]))
