"""The model's rows: one per barangay and decision week, with its features and its label.

A row (barangay b, decision week o) stands for the decision made at the end of week o.

WHAT IS KNOWN. A value for week w may be used at o only if its `available_week` is o or earlier.
Case counts carry their own (the reporting delay of the file they came from, so two towns can
differ) and weekly weather carries its own (1 week). Nothing else here computes a delay. This is
the one rule that keeps later information out of the features.

TARGET. Weeks o+1 and o+2 (`horizon_weeks`).

LABEL (default "barangay_count"): the two target weeks together have at least `label_floor` cases
AND more than the barangay's usual high, the `label_percentile`th percentile of its own earlier
two-week totals whose weeks were all known at o. It needs at least `label_min_history_weeks` of
known history. While a barangay has less than that, the fallback applies: at least
`label_short_history_floor` cases in the two target weeks (None switches the fallback off, and the
row then has no label). The alternative "purok" (any purok with at least `label_floor` cases in the
target weeks) refuses to run unless every barangay has purok rows. The label is unknown, never 0,
when the target weeks are past the town's data. Each row's `label_rule` says which rule labelled it:
"usual_high", "short_history_floor", "purok", or empty when it has no label.

FEATURES (see FEATURE_DEFINITIONS). A row missing any of them is dropped, never filled in.
A town without case data has no rows and contributes nothing to its neighbours' values.

A row exists only where the barangay's town has case data covering week o.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from model.cases import CaseData
from model.puroks import purok_key
from model.registry import Barangay
from model.spatial import Adjacency
from model.week_calendar import WeekCalendar

NEVER = 10**9  # "available" index of a value that does not exist

FEATURE_DEFINITIONS = {
    "cases_latest": "cases of the barangay in its latest known week",
    "rate_4w": "its cases in the latest 4 known weeks, per 1,000 people",
    "change_4w": "rate_4w minus the same rate for the 4 weeks before",
    "neighbour_rate_4w": "cases of the neighbouring barangays in each one's latest 4 known weeks, summed, per 1,000 of their summed population (only neighbours whose town has data)",
    "season_sin": "sine of the day of year of the first target week's start, divided by 365.25, times 2 pi",
    "season_cos": "cosine of the same angle",
    "rain_1_4": "mean weekly rain total (mm) over the latest 4 known weather weeks of the town",
    "rain_5_8": "mean weekly rain total (mm) over the 4 weather weeks before those",
    "temp_1_4": "mean weekly temperature (C) over the latest 4 known weather weeks",
    "temp_5_8": "mean weekly temperature (C) over the 4 weather weeks before those",
    "log_population": "natural logarithm of the 2020 population",
    "log_density": "natural logarithm of people per square kilometre",
}
DEFAULT_FEATURES = tuple(FEATURE_DEFINITIONS)
TOWN_PREFIX = "town_"  # optional indicator columns, one per town after the first


class FeatureError(ValueError):
    """The inputs cannot make the requested rows or label."""


@dataclass(frozen=True)
class Settings:
    horizon_weeks: int = 2
    label: str = "barangay_count"  # or "purok"
    label_floor: int = 3
    label_percentile: float = 90.0
    label_min_history_weeks: int = 52
    label_short_history_floor: int | None = 3  # used under that history; None: no label there
    window_weeks: int = 4
    features: tuple[str, ...] = DEFAULT_FEATURES
    town_indicator: bool = False

    def __post_init__(self):
        if self.label not in ("barangay_count", "purok"):
            raise FeatureError(f'label must be "barangay_count" or "purok", not {self.label!r}')
        unknown = [f for f in self.features if f not in FEATURE_DEFINITIONS]
        if unknown or not self.features:
            raise FeatureError(f"unknown or no features: {unknown}")
        if self.horizon_weeks < 1 or self.window_weeks < 1 or self.label_floor < 1:
            raise FeatureError("horizon_weeks, window_weeks and label_floor must be 1 or more")
        if self.label_short_history_floor is not None and self.label_short_history_floor < 1:
            raise FeatureError("label_short_history_floor must be 1 or more, or None")


@dataclass
class Dataset:
    rows: pd.DataFrame  # psgc, town_psgc, origin, origin_week, features..., neighbour_count, threshold, y, label_known, label_rule
    features: list[str]
    settings: Settings
    dropped: dict[str, int] = field(default_factory=dict)  # town -> rows dropped for a missing feature
    towns: list[str] = field(default_factory=list)


@dataclass
class _Panel:
    """Everything as arrays indexed by (calendar week, barangay)."""

    codes: list[str]
    cases: np.ndarray  # NaN where there is no data
    available: np.ndarray  # calendar index from which the count is known
    first: np.ndarray  # first and last data week of each barangay
    last: np.ndarray


def _panel(data: CaseData, calendar: WeekCalendar) -> _Panel:
    frame = data.barangay_weeks
    codes = sorted(frame["psgc"].unique())
    column = {c: i for i, c in enumerate(codes)}
    size = len(calendar.weeks)
    cases = np.full((size, len(codes)), np.nan)
    available = np.full((size, len(codes)), NEVER, dtype=np.int64)
    w = np.array([calendar.index(x) for x in frame["week_label"]])
    b = np.array([column[x] for x in frame["psgc"]])
    cases[w, b] = frame["cases"].to_numpy(dtype=float)
    available[w, b] = [calendar.index(x) for x in frame["available_week"]]
    have = ~np.isnan(cases)
    first = have.argmax(axis=0)
    last = size - 1 - have[::-1].argmax(axis=0)
    return _Panel(codes, cases, available, first, last)


def _latest_known(panel: _Panel, origin: int) -> np.ndarray:
    """For each barangay the last week whose count is known at `origin` (-1 if none)."""
    known = panel.available[: origin + 1] <= origin
    return np.where(known.any(axis=0), origin - known[::-1].argmax(axis=0), -1)


def _window(panel: _Panel, b: int, end: int, length: int, origin: int) -> float:
    """The sum of `length` weeks ending at `end`, or NaN unless every one of them is known at `origin`."""
    start = end - length + 1
    if start < 0 or (panel.available[start : end + 1, b] > origin).any():
        return math.nan
    return float(panel.cases[start : end + 1, b].sum())


def _weather_arrays(weekly: pd.DataFrame, calendar: WeekCalendar) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    size = len(calendar.weeks)
    rain, temp = np.full(size, np.nan), np.full(size, np.nan)
    available = np.full(size, NEVER, dtype=np.int64)
    for row in weekly.itertuples(index=False):
        i = calendar.index(row.week_label)
        rain[i], temp[i], available[i] = row.precip_total_mm, row.tmean_c, calendar.index(row.available_week)
    return rain, temp, available


def _weather_features(arrays, origin: int, length: int) -> tuple[float, float, float, float]:
    rain, temp, available = arrays
    known = np.flatnonzero(available[: origin + 1] <= origin)
    missing = (math.nan,) * 4
    if not len(known):
        return missing
    latest = int(known[-1])
    # Stale weather is not quietly reused: the latest known week must be the one the delay allows.
    if origin - latest > available[latest] - latest:
        return missing
    if latest - 2 * length + 1 < 0:
        return missing
    near, far = slice(latest - length + 1, latest + 1), slice(latest - 2 * length + 1, latest - length + 1)
    if (available[far] > origin).any() or (available[near] > origin).any():
        return missing
    return float(rain[near].mean()), float(rain[far].mean()), float(temp[near].mean()), float(temp[far].mean())


def _season(calendar: WeekCalendar, origin: int) -> tuple[float, float]:
    if origin + 1 >= len(calendar.weeks):
        return math.nan, math.nan
    day = calendar.weeks[origin + 1].start.timetuple().tm_yday
    angle = 2 * math.pi * day / 365.25
    return math.sin(angle), math.cos(angle)


def _purok_counts(data: CaseData, calendar: WeekCalendar, codes: list[str]) -> dict:
    puroks = data.purok_weeks
    without = sorted(set(codes) - set(puroks["psgc"]))
    if without:
        raise FeatureError(f'the "purok" label needs purok rows for every barangay; {len(without)} have none (for example {without[0]})')
    counts: dict = {}
    for row in puroks.itertuples(index=False):
        weeks = counts.setdefault((row.psgc, purok_key(row.purok)), {})
        week = calendar.index(row.week_label)
        weeks[week] = weeks.get(week, 0) + row.cases
    return counts


def build_dataset(
    data: CaseData,
    *,
    registry: list[Barangay],
    adjacency: Adjacency,
    weather: dict[str, pd.DataFrame],
    calendar: WeekCalendar,
    settings: Settings = Settings(),
    score_origin: int | None = None,
) -> Dataset:
    """`weather` maps a town code to its weekly table (model.weather.weekly_weather).

    `score_origin` (a calendar position) asks for the rows of that one decision week, which may be past
    the last case week: what the app scores. A barangay has a row if its counts reach that week once the
    reporting delay is added, and a neighbour counts if its data reaches the barangay's latest known week.
    The rows have no label. Without it the rows are the training rows, unchanged."""
    panel = _panel(data, calendar)
    info = {b.psgc: b for b in registry}
    town_of_column = [info[c].town_psgc for c in panel.codes]
    towns = sorted(set(town_of_column))
    missing_weather = [t for t in towns if t not in weather]
    if missing_weather:
        raise FeatureError(f"no weekly weather for town(s) {missing_weather}")
    arrays = {t: _weather_arrays(weather[t], calendar) for t in towns}
    population = np.array([info[c].population for c in panel.codes], dtype=float)
    density = np.array([info[c].population / info[c].area_km2 for c in panel.codes])
    column = {c: i for i, c in enumerate(panel.codes)}
    neighbours = [[column[n] for n in adjacency.neighbours(c) if n in column] for c in panel.codes]
    puroks = _purok_counts(data, calendar, panel.codes) if settings.label == "purok" else None
    purok_names = {c: [k for k in puroks if k[0] == c] for c in panel.codes} if puroks is not None else {}

    k, h = settings.window_weeks, settings.horizon_weeks
    indicator = [f"{TOWN_PREFIX}{t}" for t in towns[1:]] if settings.town_indicator else []
    records = []
    dropped = {t: 0 for t in towns}
    origins = range(int(panel.first.min()), int(panel.last.max()) + 1) if score_origin is None else [score_origin]
    reach = panel.available[panel.last, np.arange(len(panel.codes))]  # the last decision week each barangay's data serves
    for origin in origins:
        latest = _latest_known(panel, origin)
        recent = np.array([_window(panel, b, int(latest[b]), k, origin) if latest[b] >= 0 else math.nan for b in range(len(panel.codes))])
        weather_now = {t: _weather_features(arrays[t], origin, k) for t in towns}
        sin, cos = _season(calendar, origin)
        label_week = calendar.weeks[origin].label
        for b, code in enumerate(panel.codes):
            if not panel.first[b] <= origin <= (panel.last[b] if score_origin is None else reach[b]):
                continue
            town = town_of_column[b]
            end = int(latest[b])
            own = recent[b]
            before = _window(panel, b, end - k, k, origin) if end >= 0 else math.nan
            with_data = [
                n for n in neighbours[b]
                if not math.isnan(recent[n]) and panel.first[n] <= origin
                and (origin <= panel.last[n] if score_origin is None else panel.last[n] >= end)
            ]
            people = population[with_data].sum()
            rain_near, rain_far, temp_near, temp_far = weather_now[town]
            values = {
                "cases_latest": panel.cases[end, b] if end >= 0 else math.nan,
                "rate_4w": own / population[b] * 1000,
                "change_4w": (own - before) / population[b] * 1000,
                "neighbour_rate_4w": recent[with_data].sum() / people * 1000 if with_data else math.nan,
                "season_sin": sin,
                "season_cos": cos,
                "rain_1_4": rain_near,
                "rain_5_8": rain_far,
                "temp_1_4": temp_near,
                "temp_5_8": temp_far,
                "log_population": math.log(population[b]),
                "log_density": math.log(density[b]),
            }
            row = {name: values[name] for name in settings.features}
            if any(math.isnan(v) for v in row.values()):
                dropped[town] += 1
                continue
            for name in indicator:
                row[name] = 1.0 if name == f"{TOWN_PREFIX}{town}" else 0.0
            threshold, y, label_known, label_rule = _label(panel, b, code, origin, settings, puroks, purok_names)
            records.append({
                "psgc": code, "town_psgc": town, "origin": origin, "origin_week": label_week, **row,
                "neighbour_count": len(with_data), "threshold": threshold, "y": y, "label_known": label_known,
                "label_rule": label_rule,
            })
    features = [*settings.features, *indicator]
    columns = ["psgc", "town_psgc", "origin", "origin_week", *features, "neighbour_count", "threshold", "y", "label_known", "label_rule"]
    rows = pd.DataFrame(records, columns=columns).sort_values(["origin", "psgc"], kind="stable").reset_index(drop=True)
    return Dataset(rows, features, settings, dropped, towns)


def _label(panel: _Panel, b: int, code: str, origin: int, s: Settings, puroks, purok_names) -> tuple[float, float, float, str]:
    """(threshold, label 0/1 or NaN, calendar index from which the label is known or NaN, rule used)."""
    h = s.horizon_weeks
    target = range(origin + 1, origin + h + 1)
    if target[-1] > panel.last[b]:
        return math.nan, math.nan, math.nan, ""
    known_at = float(panel.available[target[-1], b])
    if puroks is not None:
        hit = any(sum(puroks[key].get(w, 0) for w in target) >= s.label_floor for key in purok_names[code])
        return float(s.label_floor), float(hit), known_at, "purok"
    known = panel.available[: origin + 1, b] <= origin
    history = panel.cases[: origin + 1, b][known]
    total = float(panel.cases[origin + 1 : origin + h + 1, b].sum())
    if len(history) < s.label_min_history_weeks:
        if s.label_short_history_floor is None:
            return math.nan, math.nan, math.nan, ""
        return math.nan, float(total >= s.label_short_history_floor), known_at, "short_history_floor"
    totals = np.convolve(history, np.ones(h), mode="valid")  # overlapping totals of h known weeks (they are consecutive)
    usual_high = float(np.percentile(totals, s.label_percentile))
    return usual_high, float(total >= s.label_floor and total > usual_high), known_at, "usual_high"
