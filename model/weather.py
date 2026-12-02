"""Daily weather from stored files, and the weekly values and lags built from it.

This module never touches the network. The files it reads were downloaded once by
model/download_weather.py and are described in data/weather/manifest.json.

Weather is municipal: one series for the whole of Daraga, the average of the two ERA5 grid
cells on either side of the population-weighted centre (the stored series "main" and "south").
It is the same for every barangay, so it can shift overall risk but cannot change the order
of the barangays. It is computed here in full (every weekly value, every lag) and the model
chooses a small set from it.

Settings, all in one place:
- WET_DAY_MM: a wet day has at least this much precipitation (1 mm).
- WEATHER_AVAILABILITY_DELAY_WEEKS: weather for week t is treated as known from week t + 1.
  PROVISIONAL: the archive itself runs a few days behind real time.
- DEFAULT_LAGS: weekly values are also given 1 to 8 weeks back.
"""

from __future__ import annotations

import hashlib
import json
from abc import ABC, abstractmethod
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

from model import paths
from model.cases import available_week
from model.week_calendar import WeekCalendar

SOURCE_NAME = "Open-Meteo Historical Weather API"
MODEL = "era5"  # one weather model for the whole series, never a blend
TIMEZONE = "Asia/Manila"  # daily values follow the local calendar day
FIRST_DATE = "2019-01-01"
DAILY_VARIABLES = ("precipitation_sum", "temperature_2m_mean", "temperature_2m_min", "temperature_2m_max")
EXPECTED_UNITS = {"precipitation_sum": "mm", "temperature_2m_mean": "°C", "temperature_2m_min": "°C", "temperature_2m_max": "°C"}
LICENCE = "CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)"
ATTRIBUTION = (
    "Weather data by Open-Meteo.com (https://open-meteo.com/), licensed under CC BY 4.0. "
    "Contains modified Copernicus Climate Change Service information (ERA5). "
    "Changes made: the daily values of two grid cells were averaged, and daily values were aggregated to weeks."
)

# Daraga's municipal series: the equal-weight average of two stored series, which come from two different
# ERA5 grid cells. The population-weighted centre (13.13 N) lies almost midway between the cells at 13.25 N
# and 13.0 N, and the cells differ by about 12 mm of rain a week, so neither cell alone represents Daraga.
MUNICIPAL_ID = "municipal"
MUNICIPAL_COMPONENTS = ("main", "south")
MUNICIPAL_METHOD = (
    "Equal-weight average of the daily values of the two ERA5 grid cells on either side of the population-weighted "
    "centre: series main (13.25 N, 123.75 E) and series south (13.0 N, 123.75 E). Daily precipitation and mean "
    "temperature are averaged; the daily minimum and maximum temperature are the averages of the two cells' daily "
    "minimum and maximum. Both raw series are kept unchanged."
)

WET_DAY_MM = 1.0
WEATHER_AVAILABILITY_DELAY_WEEKS = 1
WEATHER_DELAY_STATUS = "PROVISIONAL"
DEFAULT_LAGS = tuple(range(1, 9))

DAILY_COLUMNS = ["date", "precip_mm", "tmean_c", "tmin_c", "tmax_c"]
WEEKLY_VALUES = ["precip_total_mm", "wet_days", "precip_max_day_mm", "tmean_c", "tmin_c", "tmax_c"]
_FROM_API = dict(zip(DAILY_COLUMNS[1:], DAILY_VARIABLES))


class WeatherError(ValueError):
    """The weather data or its description is incomplete or inconsistent."""


class WeatherSource(ABC):
    """Where daily weather comes from. Open-Meteo is the first source; PAGASA can be added later."""

    @abstractmethod
    def daily(self) -> pd.DataFrame:
        """Columns date (YYYY-MM-DD text), precip_mm, tmean_c, tmin_c, tmax_c; one row per day, no gaps, no missing values."""


def parse_daily(info: dict, *, source: str = "weather") -> pd.DataFrame:
    """Daily rows from an Open-Meteo response. Days at the end that the archive does not have yet
    (missing values) are dropped; a gap or missing value anywhere else is an error."""
    daily = info.get("daily")
    if not isinstance(daily, dict) or "time" not in daily:
        raise WeatherError(f"{source}: the response has no daily data")
    missing = [v for v in DAILY_VARIABLES if v not in daily]
    if missing:
        raise WeatherError(f"{source}: missing variable(s) {', '.join(missing)}")
    units = info.get("daily_units") or {}
    wrong = {v: units.get(v) for v in DAILY_VARIABLES if units.get(v) != EXPECTED_UNITS[v]}
    if wrong:
        raise WeatherError(f"{source}: unexpected units {wrong}, expected {EXPECTED_UNITS}")
    if info.get("timezone") != TIMEZONE:
        raise WeatherError(f'{source}: time zone is "{info.get("timezone")}", expected "{TIMEZONE}"')

    days = list(daily["time"])
    if any(len(daily[v]) != len(days) for v in DAILY_VARIABLES):
        raise WeatherError(f"{source}: the variables have different lengths")
    rows = list(zip(days, *(daily[v] for v in DAILY_VARIABLES)))
    while rows and any(value is None for value in rows[-1][1:]):
        rows.pop()
    if not rows:
        raise WeatherError(f"{source}: no complete days")

    problems = []
    expected = date.fromisoformat(rows[0][0])
    for row in rows:
        if row[0] != expected.isoformat():
            problems.append(f"expected {expected.isoformat()} but found {row[0]}")
            break
        expected += timedelta(days=1)
    for row in rows:
        for name, value in zip(DAILY_VARIABLES, row[1:]):
            if value is None or not isinstance(value, (int, float)) or isinstance(value, bool):
                problems.append(f"{row[0]}: {name} is missing or not a number")
        if row[1] is not None and isinstance(row[1], (int, float)) and row[1] < 0:
            problems.append(f"{row[0]}: precipitation is negative")
        if len(problems) >= 10:
            break
    if problems:
        raise WeatherError(f"{source}: the daily series is not usable: " + "; ".join(problems))

    frame = pd.DataFrame(rows, columns=["date", *DAILY_VARIABLES]).rename(columns={v: k for k, v in _FROM_API.items()})
    return frame[DAILY_COLUMNS]


def load_manifest(path: str | Path = paths.WEATHER_MANIFEST) -> dict:
    """Reads the manifest and checks it: one model for every file, the right time zone, and every
    stored file still matches its recorded SHA-256."""
    path = Path(path)
    manifest = json.loads(path.read_text(encoding="utf-8"))
    problems = []
    if manifest.get("model") != MODEL:
        problems.append(f'the manifest model is "{manifest.get("model")}", expected "{MODEL}"')
    if manifest.get("timezone") != TIMEZONE:
        problems.append(f'the manifest time zone is "{manifest.get("timezone")}", expected "{TIMEZONE}"')
    ids = [e["id"] for e in manifest.get("entries", [])]
    if "main" not in ids or len(set(ids)) != len(ids):
        problems.append("the manifest must list the series 'main' once, and no id twice")
    problems += _check_municipal(manifest)
    for e in manifest.get("entries", []):
        if e.get("model") != manifest.get("model"):
            problems.append(f'{e["id"]}: model "{e.get("model")}" differs from the manifest model')
        if e.get("timezone") != TIMEZONE:
            problems.append(f'{e["id"]}: time zone "{e.get("timezone")}" is not {TIMEZONE}')
        file = path.parent / e["file"]
        if not file.exists():
            problems.append(f'{e["id"]}: the file {e["file"]} is missing')
        elif hashlib.sha256(file.read_bytes()).hexdigest() != e["sha256"]:
            problems.append(f'{e["id"]}: {e["file"]} does not match its recorded SHA-256')
    if problems:
        raise WeatherError("The weather manifest is not consistent: " + "; ".join(problems))
    return manifest


def _check_municipal(manifest: dict) -> list[str]:
    """The municipal series must be defined in the manifest, from the expected two series, in two different grid cells."""
    section = manifest.get("municipal_series")
    if not isinstance(section, dict):
        return ["the manifest does not define the municipal series"]
    problems = []
    if tuple(section.get("components", ())) != MUNICIPAL_COMPONENTS:
        problems.append(f"the municipal series is made from {section.get('components')}, expected {list(MUNICIPAL_COMPONENTS)}")
    if section.get("method") != MUNICIPAL_METHOD:
        problems.append("the municipal series method in the manifest differs from the one in the code")
    entries = {e["id"]: e for e in manifest.get("entries", [])}
    if all(c in entries for c in MUNICIPAL_COMPONENTS):
        cells = {(entries[c]["returned_lat"], entries[c]["returned_lon"]) for c in MUNICIPAL_COMPONENTS}
        if len(cells) != len(MUNICIPAL_COMPONENTS):
            problems.append("the municipal series components come from the same grid cell, so averaging them does nothing")
    else:
        problems.append("a municipal series component is not in the manifest")
    return problems


def average_daily(frames: list[pd.DataFrame]) -> pd.DataFrame:
    """The equal-weight average of daily series covering exactly the same days. Precipitation, mean, minimum
    and maximum temperature are each averaged across the series."""
    dates = frames[0]["date"].tolist()
    if any(f["date"].tolist() != dates for f in frames[1:]):
        raise WeatherError("the series to average do not cover exactly the same days")
    out = pd.DataFrame({"date": dates})
    for col in DAILY_COLUMNS[1:]:
        out[col] = (sum(f[col].astype(float).to_numpy() for f in frames) / len(frames)).round(6)  # rounds away floating-point noise
    return out[DAILY_COLUMNS]


class StoredMunicipalWeather(WeatherSource):
    """Daraga's municipal series: the average of the stored `main` and `south` series. Never calls the network."""

    def __init__(self, manifest_path: str | Path = paths.WEATHER_MANIFEST):
        self.manifest_path = Path(manifest_path)
        self.manifest = load_manifest(self.manifest_path)  # checks the definition and the files
        self.components = [StoredOpenMeteo(c, self.manifest_path) for c in MUNICIPAL_COMPONENTS]

    def daily(self) -> pd.DataFrame:
        return average_daily([c.daily() for c in self.components])


class StoredOpenMeteo(WeatherSource):
    """Reads one series of the stored Open-Meteo download. Never calls the network."""

    def __init__(self, series: str = "main", manifest_path: str | Path = paths.WEATHER_MANIFEST):
        self.manifest_path = Path(manifest_path)
        self.manifest = load_manifest(self.manifest_path)
        entries = {e["id"]: e for e in self.manifest["entries"]}
        if series not in entries:
            raise WeatherError(f'No series "{series}" in the manifest (have {sorted(entries)})')
        self.entry = entries[series]

    def daily(self) -> pd.DataFrame:
        info = json.loads((self.manifest_path.parent / self.entry["file"]).read_text(encoding="utf-8"))
        return parse_daily(info, source=self.entry["id"])


def weekly_weather(
    daily: pd.DataFrame,
    calendar: WeekCalendar,
    *,
    wet_day_mm: float = WET_DAY_MM,
    availability_delay_weeks: int = WEATHER_AVAILABILITY_DELAY_WEEKS,
) -> pd.DataFrame:
    """One row per complete calendar week (all 7 days present): week_label, the weekly values, available_week.

    A week the daily data only partly covers (the first or last) is left out, never filled in."""
    by_day = daily.set_index("date")
    first, last = date.fromisoformat(daily["date"].iloc[0]), date.fromisoformat(daily["date"].iloc[-1])
    rows = []
    for week in calendar.weeks:
        if week.end < first or week.start > last:
            continue
        if week.start < first or week.end > last:
            continue
        days = by_day.loc[[(week.start + timedelta(days=i)).isoformat() for i in range(7)]]
        rows.append({
            "week_label": week.label,
            "precip_total_mm": float(days["precip_mm"].sum()),
            "wet_days": int((days["precip_mm"] >= wet_day_mm).sum()),
            "precip_max_day_mm": float(days["precip_mm"].max()),
            "tmean_c": float(days["tmean_c"].mean()),
            "tmin_c": float(days["tmin_c"].min()),
            "tmax_c": float(days["tmax_c"].max()),
            "available_week": available_week(calendar, week.label, availability_delay_weeks),
        })
    return pd.DataFrame(rows, columns=["week_label", *WEEKLY_VALUES, "available_week"])


def add_lags(weekly: pd.DataFrame, calendar: WeekCalendar, lags: tuple[int, ...] = DEFAULT_LAGS, values: list[str] | None = None) -> pd.DataFrame:
    """Adds `<value>_lag<k>`: the value from k calendar weeks earlier (missing if that week is not in the table).

    A lag only ever looks backwards, so a row never sees weather from its own week or later through a lag."""
    values = values or WEEKLY_VALUES
    if any(k < 1 for k in lags):
        raise ValueError("lags must be 1 week or more")
    by_week = weekly.set_index("week_label")
    out = weekly.copy()
    for k in lags:
        earlier = [
            calendar.weeks[calendar.index(label) - k].label if calendar.index(label) - k >= 0 else None
            for label in weekly["week_label"]
        ]
        for v in values:
            out[f"{v}_lag{k}"] = [by_week[v].get(label) if label is not None else None for label in earlier]
            out[f"{v}_lag{k}"] = out[f"{v}_lag{k}"].astype("float64")
    return out
