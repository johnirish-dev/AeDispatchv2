"""Weekly dengue case counts per barangay: the file format, the loader and its checks.

A case file has one row per barangay and week (or per purok, when puroks are known):

    week,barangay,purok,cases[,municipality][,data_label]
    2026-W45,Bañadero,,3
    2026-W45,Sagpon,Purok 2,1

Towns. A file covers one or more of the towns in data/registry/towns.csv, and nothing assumes
which. Its town comes from a `municipality` column, or from the `towns` argument when the file
has no column and covers one town. If the registry holds more than one town and neither says,
the load stops. Barangay names are matched within their town only, so a name that exists in two
towns is never mixed up. A town the file does not cover is unknown: it gets no rows, never zeros.
Files for different towns can have different date ranges, modes and delays (see `combine`).

- `week` is a week label from the provisional week calendar (data/registry/week_calendar.csv).
- `barangay` is matched to its PSGC code through the name table; an unknown name stops the load.
- `purok` is optional (the column may be left out). Within one barangay-week, either all rows name
  a purok or there is a single row without one. A purok name is at most 40 characters: letters,
  numbers, spaces and . , ' - ( ) / # &.
- `cases` is a whole number, 0 or more.
- `data_label`, if present, must equal the label the file is loaded as (REAL or SYNTHETIC).

Missing rows are never decided silently. Every load names its mode:
- "complete" (the default): every barangay of each town in the file must have a row for every week
  from that town's first to its last week. A missing barangay-week is an error.
- "sparse": a missing barangay-week means 0 cases.

The loader is all-or-nothing: it stops and lists every problem it finds.

Reporting delay: a count for week t is treated as known from week t + delay. The delay is a
setting, 2 weeks by default and PROVISIONAL until the health office confirms it. Stage 6 uses
`available_week` so that a prediction for a week only sees data known by then.
"""

from __future__ import annotations

import csv
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

import pandas as pd

from model.names import TownNames
from model.puroks import purok_key
from model.registry import Barangay
from model.towns import Town, TownError, load_towns, match_town
from model.week_calendar import CalendarError, WeekCalendar

Mode = Literal["complete", "sparse"]
DataLabel = Literal["REAL", "SYNTHETIC"]

MODES: tuple[str, ...] = ("complete", "sparse")
DATA_LABELS: tuple[str, ...] = ("REAL", "SYNTHETIC")
DEFAULT_REPORTING_DELAY_WEEKS = 2
REPORTING_DELAY_STATUS = "PROVISIONAL"

REQUIRED_COLUMNS = ["week", "barangay", "cases"]
OPTIONAL_COLUMNS = ["purok", "municipality", "data_label"]
MAX_PROBLEMS_SHOWN = 30
# A purok name is kept and printed on notices, so it is short and holds no free text.
MAX_PUROK = 40
PUROK_PUNCTUATION = " .,'’()/#&–-"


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
    reporting_delay_weeks: int | None  # None when combined files use different delays
    reporting_delay_status: str
    first_week: str
    last_week: str
    weeks: int
    barangays: int
    total_cases: int
    rows_in_file: int
    has_puroks: bool
    filled_zeros: int
    towns: tuple[tuple[str, str, str], ...] = ()  # (town PSGC, first week, last week) for each town covered

    def describe(self) -> str:
        purok = "yes" if self.has_puroks else "no"
        delay = "differs by file" if self.reporting_delay_weeks is None else f"{self.reporting_delay_weeks} week(s)"
        towns = "; ".join(f"town {code}: {first} to {last}" for code, first, last in self.towns)
        return (
            f"{self.source} [{self.data_label}]: {self.weeks} weeks ({self.first_week} to {self.last_week}), "
            f"{self.barangays} barangays, {self.total_cases:,} cases; mode {self.mode}"
            + (f" ({self.filled_zeros} missing barangay-weeks set to 0)" if self.mode == "sparse" else "")
            + f"; puroks {purok}; reporting delay {delay}, {self.reporting_delay_status}; {towns}"
        )


@dataclass
class CaseData:
    """The loaded counts.

    barangay_weeks: one row per barangay and week (psgc, week_label, cases, available_week, data_label, town_psgc),
                    every barangay of each covered town for every week in that town's range, sorted by week then psgc.
                    Towns the data does not cover have no rows.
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
    names: TownNames,
    calendar: WeekCalendar,
    data_label: DataLabel,
    towns: list[str] | None = None,
    town_list: list[Town] | None = None,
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

    town_list = load_towns() if town_list is None else town_list
    town_name = {x.psgc: x.name for x in town_list}
    town_of_code = {b.psgc: b.town_psgc for b in registry}
    registry_towns = sorted(set(town_of_code.values()))
    if towns is not None:
        wrong = [c for c in towns if c not in registry_towns]
        if wrong or not towns:
            raise ValueError(f"towns must be town codes in the registry ({registry_towns}), not {towns}")
    has_town_column = "municipality" in header
    only_town = None
    if not has_town_column:
        choices = towns if towns is not None else registry_towns
        if len(choices) != 1:
            raise CaseDataError(source, [f"which town is this file for? It has no municipality column and {len(choices)} towns are possible: pass the town, or add the column"])
        only_town = choices[0]

    rows: list[tuple[str, str, str, int]] = []  # psgc, week, purok, cases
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
        town = only_town
        if has_town_column:
            town = None
            try:
                town = match_town(r.get("municipality") or "", town_list)
            except TownError as e:
                problems.append(f"line {line}: {e}")
            if town is not None and town not in registry_towns:
                problems.append(f"line {line}: {town_name[town]} has no barangays in the registry")
                town = None
            elif town is not None and towns is not None and town not in towns:
                problems.append(f"line {line}: the row is for {town_name[town]}, which this load does not declare")
                town = None
        psgc = None
        if town is None:
            bad = True
        else:
            psgc = names.lookup(name, town)
            if psgc is None:
                problems.append(f'line {line}: barangay "{name}" does not match any barangay or alias of {town_name.get(town, town)}')
                bad = True
        if not cases_text.isdigit():
            problems.append(f'line {line}: cases "{cases_text}" must be a whole number, 0 or more')
            bad = True
        if "data_label" in header and label != data_label:
            problems.append(f'line {line}: data_label "{label}" but the file is loaded as {data_label}')
            bad = True
        if len(purok) > MAX_PUROK:
            problems.append(f"line {line}: the purok name is longer than {MAX_PUROK} characters")
            bad = True
        elif not all(c.isalnum() or c in PUROK_PUNCTUATION or unicodedata.category(c).startswith("M") for c in purok):
            problems.append(f'line {line}: purok "{purok}" may use letters, numbers, spaces and . , \' - ( ) / # & only')
            bad = True
        if not bad:
            rows.append((psgc, week, purok, int(cases_text)))

    if not rows and not problems:
        problems.append("the file has no rows")
    problems.extend(_check_rows(rows))

    covered = sorted(towns) if towns is not None else sorted({town_of_code[p] for p, _, _, _ in rows})
    ranges: dict[str, list[str]] = {}  # town -> its weeks
    filled = 0
    if rows and not problems:
        present = {(p, w) for p, w, _, _ in rows}
        for town in covered:
            own = [calendar.index(w) for p, w, _, _ in rows if town_of_code[p] == town]
            if not own:
                problems.append(f"{town_name.get(town, town)}: declared, but the file has no rows for it")
                continue
            weeks = [w.label for w in calendar.weeks[min(own) : max(own) + 1]]
            ranges[town] = weeks
            members = sorted(p for p, c in town_of_code.items() if c == town)
            missing = [(p, w) for w in weeks for p in members if (p, w) not in present]
            if mode == "complete" and missing:
                for p, w in missing[:MAX_PROBLEMS_SHOWN]:
                    problems.append(f"{w}: no row for barangay {p} (mode complete; use mode sparse only if a missing row really means 0)")
                if len(missing) > MAX_PROBLEMS_SHOWN:
                    problems.append(f"{town_name.get(town, town)}: {len(missing)} barangay-weeks missing in all")
            filled += len(missing)
            try:
                available_week(calendar, weeks[-1], reporting_delay_weeks)
            except CalendarError as e:
                problems.append(str(e))

    if problems:
        raise CaseDataError(source, problems)

    totals: dict[tuple[str, str], int] = {}
    for p, w, _, c in rows:
        totals[(p, w)] = totals.get((p, w), 0) + c
    records = []
    for town, weeks in ranges.items():
        members = sorted(p for p, c in town_of_code.items() if c == town)
        for w in weeks:
            known_by = available_week(calendar, w, reporting_delay_weeks)
            records += [(p, w, totals.get((p, w), 0), known_by, data_label, town) for p in members]
    records.sort(key=lambda r: (calendar.index(r[1]), r[0]))
    barangay_weeks = _barangay_frame(records)
    purok_weeks = pd.DataFrame(
        sorted((p, w, k, c) for p, w, k, c in rows if k),
        columns=["psgc", "week_label", "purok", "cases"],
    ).astype({"psgc": "string", "week_label": "string", "purok": "string", "cases": "int64"})

    summary = _summary(
        barangay_weeks, source=source, data_label=data_label, mode=mode, delay=reporting_delay_weeks,
        rows_in_file=len(rows), has_puroks=not purok_weeks.empty, filled=filled if mode == "sparse" else 0, calendar=calendar,
    )
    return CaseData(barangay_weeks, purok_weeks, summary)


def _barangay_frame(records) -> pd.DataFrame:
    return pd.DataFrame(records, columns=["psgc", "week_label", "cases", "available_week", "data_label", "town_psgc"]).astype(
        {"psgc": "string", "week_label": "string", "available_week": "string", "data_label": "string", "town_psgc": "string", "cases": "int64"}
    )


def _summary(frame, *, source, data_label, mode, delay, rows_in_file, has_puroks, filled, calendar) -> CaseSummary:
    labels = sorted(set(frame["week_label"]), key=calendar.index)
    towns = []
    for town in sorted(set(frame["town_psgc"])):
        own = sorted(set(frame.loc[frame["town_psgc"] == town, "week_label"]), key=calendar.index)
        towns.append((town, own[0], own[-1]))
    return CaseSummary(
        source=source, data_label=data_label, mode=mode, reporting_delay_weeks=delay,
        reporting_delay_status=REPORTING_DELAY_STATUS, first_week=labels[0], last_week=labels[-1], weeks=len(labels),
        barangays=int(frame["psgc"].nunique()), total_cases=int(frame["cases"].sum()), rows_in_file=rows_in_file,
        has_puroks=has_puroks, filled_zeros=filled, towns=tuple(towns),
    )


def combine(parts: list[CaseData], calendar: WeekCalendar) -> CaseData:
    """Puts files for different towns side by side. Each keeps its own weeks and delay (already in
    `available_week`). The same town twice, or a mix of REAL and SYNTHETIC, is an error."""
    if not parts:
        raise ValueError("nothing to combine")
    labels = {p.summary.data_label for p in parts}
    if len(labels) > 1:
        raise CaseDataError("combined files", ["REAL and SYNTHETIC data cannot be combined"])
    seen: set[str] = set()
    for p in parts:
        towns = {t for t, _, _ in p.summary.towns}
        if towns & seen:
            raise CaseDataError("combined files", [f"town {c} is in more than one file" for c in sorted(towns & seen)])
        seen |= towns
    frame = _barangay_frame([tuple(r) for p in parts for r in p.barangay_weeks.itertuples(index=False, name=None)])
    order = frame.assign(_w=[calendar.index(w) for w in frame["week_label"]]).sort_values(["_w", "psgc"]).index
    frame = frame.loc[order].reset_index(drop=True)
    puroks = pd.concat([p.purok_weeks for p in parts], ignore_index=True).sort_values(["psgc", "week_label", "purok"]).reset_index(drop=True)
    modes = {p.summary.mode for p in parts}
    delays = {p.summary.reporting_delay_weeks for p in parts}
    summary = _summary(
        frame, source=" + ".join(p.summary.source for p in parts), data_label=labels.pop(),
        mode=modes.pop() if len(modes) == 1 else "mixed", delay=delays.pop() if len(delays) == 1 else None,
        rows_in_file=sum(p.summary.rows_in_file for p in parts), has_puroks=not puroks.empty,
        filled=sum(p.summary.filled_zeros for p in parts), calendar=calendar,
    )
    return CaseData(frame, puroks, summary)


def _check_header(header: list[str]) -> list[str]:
    problems = []
    missing = [c for c in REQUIRED_COLUMNS if c not in header]
    if missing:
        problems.append(f"missing column(s): {', '.join(missing)} (expected week,barangay,purok,cases; purok, municipality and data_label are optional)")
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
        key = (p, w, purok_key(k))
        if key in seen:
            problems.append(f"{w}, {p}{', ' + k if k else ''}: appears more than once")
        seen.add(key)
        kinds.setdefault((p, w), set()).add(bool(k))
    for (p, w), has in sorted(kinds.items()):
        if has == {True, False}:
            problems.append(f"{w}, {p}: has both a barangay total (no purok) and purok rows; the cases would be counted twice")
    return problems
