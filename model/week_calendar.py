"""The week calendar: one table that says which week every date belongs to.

PROVISIONAL. Weeks run Sunday to Saturday, and week 1 of a year is the first one with
at least four days in it ("2026-W39" ends on 3 October 2026). This follows the
provincial health office's posted charts; the office has not yet confirmed it. To change the definition, change `build_calendar` (or replace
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
RULE = "Sunday-to-Saturday weeks, week 1 has at least 4 days of its year; taken from provincial charts, not yet confirmed"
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
    weeks = []
    for year in range(first_year, last_year + 1):
        start, stop = first_day(year), first_day(year + 1)
        for number in range(1, (stop - start).days // 7 + 1):
            end = start + timedelta(days=6)
            weeks.append(Week(f"{year}-W{number:02d}", start, end, STATUS))
            start = end + timedelta(days=1)
    return weeks


def first_day(year: int) -> date:
    """The Sunday that starts week 1: the one on or before 4 January."""
    fourth = date(year, 1, 4)
    return fourth - timedelta(days=(fourth.weekday() + 1) % 7)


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
