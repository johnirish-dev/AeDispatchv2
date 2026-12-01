"""Weekly dengue case counts per barangay: the file format, the loader and its checks.

A case file has one row per barangay and week (or per purok, when puroks are known):

    week,barangay,purok,cases[,data_label]
    2026-W45,Bañadero,,3
    2026-W45,Sagpon,Purok 2,1

- `week` is a week label from the provisional week calendar (data/registry/week_calendar.csv).
- `barangay` is matched to its PSGC code through the name table; an unknown name stops the load.
- `purok` is optional (the column may be left out). Within one barangay-week, either all rows name
  a purok or there is a single row without one.
- `cases` is a whole number, 0 or more.
- `data_label`, if present, must equal the label the file is loaded as (REAL or SYNTHETIC).

Missing rows are never decided silently. Every load names its mode:
- "complete" (the default): every barangay must have a row for every week from the first to the
  last week in the file. A missing barangay-week is an error.
- "sparse": a missing barangay-week means 0 cases.

The loader is all-or-nothing: it stops and lists every problem it finds.

Reporting delay: a count for week t is treated as known from week t + delay. The delay is a
setting, 2 weeks by default and PROVISIONAL until the health office confirms it. Stage 6 uses
`available_week` so that a prediction for a week only sees data known by then.
"""

from __future__ import annotations

import csv
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

import pandas as pd

from model.names import NameMapper
from model.registry import Barangay
from model.week_calendar import CalendarError, WeekCalendar

Mode = Literal["complete", "sparse"]
DataLabel = Literal["REAL", "SYNTHETIC"]

MODES: tuple[str, ...] = ("complete", "sparse")
DATA_LABELS: tuple[str, ...] = ("REAL", "SYNTHETIC")
DEFAULT_REPORTING_DELAY_WEEKS = 2
REPORTING_DELAY_STATUS = "PROVISIONAL"

REQUIRED_COLUMNS = ["week", "barangay", "cases"]
OPTIONAL_COLUMNS = ["purok", "data_label"]
MAX_PROBLEMS_SHOWN = 30


class CaseDataError(ValueError):
    """The case file breaks a rule. `problems` lists every problem found."""

    def __init__(self, source: str, problems: list[str]):
        self.problems = problems
        shown = problems[:MAX_PROBLEMS_SHOWN]
        more = f"\n  ... and {len(problems) - len(shown)} more" if len(problems) > len(shown) else ""
        super().__init__(f"{source}: {len(problems)} problem(s), nothing was loaded:\n  - " + "\n  - ".join(shown) + more)


@dataclass(frozen=True)
class CaseSummary:
    source: str
    data_label: str
    mode: str
    reporting_delay_weeks: int
    reporting_delay_status: str
    first_week: str
    last_week: str
    weeks: int
    barangays: int
    total_cases: int
    rows_in_file: int
    has_puroks: bool
    filled_zeros: int

    def describe(self) -> str:
        purok = "yes" if self.has_puroks else "no"
        return (
            f"{self.source} [{self.data_label}]: {self.weeks} weeks ({self.first_week} to {self.last_week}), "
            f"{self.barangays} barangays, {self.total_cases:,} cases; mode {self.mode}"
            + (f" ({self.filled_zeros} missing barangay-weeks set to 0)" if self.mode == "sparse" else "")
            + f"; puroks {purok}; reporting delay {self.reporting_delay_weeks} week(s), {self.reporting_delay_status}"
        )


@dataclass
class CaseData:
    """The loaded counts.

    barangay_weeks: one row per barangay and week (psgc, week_label, cases, available_week, data_label),
                    every barangay for every week in the range, sorted by week then psgc.
    purok_weeks:    the purok rows as given (psgc, week_label, purok, cases); empty when the file has none.
    """

    barangay_weeks: pd.DataFrame
    purok_weeks: pd.DataFrame
    summary: CaseSummary
    problems: list[str] = field(default_factory=list)


def available_week(calendar: WeekCalendar, week_label: str, delay_weeks: int) -> str:
    """The week a count for `week_label` is known by: `delay_weeks` calendar weeks later."""
    if delay_weeks < 0:
        raise ValueError("The reporting delay cannot be negative.")
    index = calendar.index(week_label) + delay_weeks
    if index >= len(calendar.weeks):
        raise CalendarError(f"{week_label} + {delay_weeks} week(s) is past the end of the week calendar.")
    return calendar.weeks[index].label


def load_weekly_counts(
    path: str | Path,
    *,
    registry: list[Barangay],
    mapper: NameMapper,
    calendar: WeekCalendar,
    data_label: DataLabel,
    mode: Mode = "complete",
    reporting_delay_weeks: int = DEFAULT_REPORTING_DELAY_WEEKS,
) -> CaseData:
    path = Path(path)
    source = path.name
    if data_label not in DATA_LABELS:
        raise ValueError(f"data_label must be one of {DATA_LABELS}, not {data_label!r}")
    if mode not in MODES:
        raise ValueError(f"mode must be one of {MODES}, not {mode!r}")
    if not isinstance(reporting_delay_weeks, int) or reporting_delay_weeks < 0:
        raise ValueError("reporting_delay_weeks must be a whole number of weeks, 0 or more")

    with open(path, encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        header = [h.strip() for h in (reader.fieldnames or [])]
        problems = _check_header(header)
        if problems:
            raise CaseDataError(source, problems)
        reader.fieldnames = header
        raw = list(reader)

    known = {b.psgc for b in registry}
    rows: list[tuple[str, str, str, int]] = []  # psgc, week, purok, cases
    unmapped: set[str] = set()
    for line, r in enumerate(raw, start=2):
        if all((v or "").strip() == "" for v in r.values()):
            continue  # a blank line
        week = (r["week"] or "").strip()
        name = r["barangay"] or ""
        purok = " ".join((r.get("purok") or "").split())
        cases_text = (r["cases"] or "").strip()
        label = (r.get("data_label") or "").strip()

        bad = False
        try:
            calendar.week(week)
        except CalendarError:
            problems.append(f'line {line}: week "{week}" is not in the week calendar')
            bad = True
        psgc = mapper.lookup(name)
        if psgc is None:
            unmapped.add(name)
            problems.append(f'line {line}: barangay "{name}" does not match any barangay or alias')
            bad = True
        elif psgc not in known:
            problems.append(f'line {line}: barangay "{name}" is not in the registry')
            bad = True
        if not cases_text.isdigit():
            problems.append(f'line {line}: cases "{cases_text}" must be a whole number, 0 or more')
            bad = True
        if "data_label" in header and label != data_label:
            problems.append(f'line {line}: data_label "{label}" but the file is loaded as {data_label}')
            bad = True
        if not bad:
            rows.append((psgc, week, purok, int(cases_text)))

    if not rows and not problems:
        problems.append("the file has no rows")
    problems.extend(_check_rows(rows))

    weeks, filled = [], 0
    if rows and not problems:
        first = min(calendar.index(w) for _, w, _, _ in rows)
        last = max(calendar.index(w) for _, w, _, _ in rows)
        weeks = [w.label for w in calendar.weeks[first : last + 1]]
        present = {(p, w) for p, w, _, _ in rows}
        missing = [(p, w) for w in weeks for p in sorted(known) if (p, w) not in present]
        if mode == "complete" and missing:
            for p, w in missing[:MAX_PROBLEMS_SHOWN]:
                problems.append(f"{w}: no row for barangay {p} (mode complete; use mode sparse only if a missing row really means 0)")
            if len(missing) > MAX_PROBLEMS_SHOWN:
                problems.append(f"... {len(missing)} barangay-weeks missing in all")
        filled = len(missing)
        try:
            available_week(calendar, weeks[-1], reporting_delay_weeks)
        except CalendarError as e:
            problems.append(str(e))

    if problems:
        raise CaseDataError(source, problems)

    totals: dict[tuple[str, str], int] = {}
    for p, w, _, c in rows:
        totals[(p, w)] = totals.get((p, w), 0) + c
    available = {w: available_week(calendar, w, reporting_delay_weeks) for w in weeks}
    barangay_weeks = pd.DataFrame(
        [(p, w, totals.get((p, w), 0), available[w], data_label) for w in weeks for p in sorted(known)],
        columns=["psgc", "week_label", "cases", "available_week", "data_label"],
    ).astype({"psgc": "string", "week_label": "string", "available_week": "string", "data_label": "string", "cases": "int64"})
    purok_weeks = pd.DataFrame(
        sorted((p, w, k, c) for p, w, k, c in rows if k),
        columns=["psgc", "week_label", "purok", "cases"],
    ).astype({"psgc": "string", "week_label": "string", "purok": "string", "cases": "int64"})

    summary = CaseSummary(
        source=source,
        data_label=data_label,
        mode=mode,
        reporting_delay_weeks=reporting_delay_weeks,
        reporting_delay_status=REPORTING_DELAY_STATUS,
        first_week=weeks[0],
        last_week=weeks[-1],
        weeks=len(weeks),
        barangays=len(known),
        total_cases=int(barangay_weeks["cases"].sum()),
        rows_in_file=len(rows),
        has_puroks=not purok_weeks.empty,
        filled_zeros=filled if mode == "sparse" else 0,
    )
    return CaseData(barangay_weeks, purok_weeks, summary)


def _check_header(header: list[str]) -> list[str]:
    problems = []
    missing = [c for c in REQUIRED_COLUMNS if c not in header]
    if missing:
        problems.append(f"missing column(s): {', '.join(missing)} (expected week,barangay,purok,cases; purok and data_label are optional)")
    unknown = [c for c in header if c not in REQUIRED_COLUMNS + OPTIONAL_COLUMNS]
    if unknown:
        problems.append(f"unknown column(s): {', '.join(unknown)}")
    if len(set(header)) != len(header):
        problems.append("a column appears twice")
    return problems


def _check_rows(rows: list[tuple[str, str, str, int]]) -> list[str]:
    problems = []
    seen: set[tuple[str, str, str]] = set()
    kinds: dict[tuple[str, str], set[bool]] = {}
    for p, w, k, _ in rows:
        key = (p, w, k.casefold())
        if key in seen:
            problems.append(f"{w}, {p}{', ' + k if k else ''}: appears more than once")
        seen.add(key)
        kinds.setdefault((p, w), set()).add(bool(k))
    for (p, w), has in sorted(kinds.items()):
        if has == {True, False}:
            problems.append(f"{w}, {p}: has both a barangay total (no purok) and purok rows; the cases would be counted twice")
    return problems
