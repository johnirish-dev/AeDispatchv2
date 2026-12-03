"""Daily weather from stored files, and the weekly values and lags built from it.

This module never touches the network. The files it reads were downloaded once by
model/download_weather.py and are described in data/weather/manifest.json.

Weather is municipal: one series per town, the average of the two ERA5 grid cells nearest the
town's population-weighted centre. Towns close together can get the same two cells and so the
same weather. Within a town it is the same for every barangay, so it can shift overall risk but cannot change the order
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
import math
from abc import ABC, abstractmethod
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

from model import paths
from model.cases import available_week
from model.registry import load_registry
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

# Each town's series: the equal-weight average of the stored series of the two ERA5 grid cells nearest the
# town's population-weighted centre. One cell is about 25 km and a centre can lie between two cells, so a
# single cell can misrepresent a town. Which stored series each town uses is listed in the manifest.
ERA5_STEP = 0.25
CELLS_PER_TOWN = 2
MUNICIPAL_METHOD = (
    "Equal-weight average of the daily values of the two ERA5 grid cells (0.25 degrees) nearest the town's "
    "population-weighted centre. Daily precipitation and mean temperature are averaged; the daily minimum and "
    "maximum temperature are the averages of the two cells' daily minimum and maximum. The raw series are kept unchanged."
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
    if not ids or len(set(ids)) != len(ids):
        problems.append("the manifest must list at least one series, and no id twice")
    problems += _check_town_series(manifest, load_registry(paths.BARANGAYS))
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


def town_centre(registry: list, town_psgc: str) -> tuple[float, float]:
    """The population-weighted average of a town's barangay centroids (latitude, longitude)."""
    mine = [b for b in registry if b.town_psgc == town_psgc]
    if not mine:
        raise WeatherError(f"no barangays are registered for town {town_psgc}")
    total = sum(b.population for b in mine)
    return sum(b.lat * b.population for b in mine) / total, sum(b.lon * b.population for b in mine) / total


def nearest_nodes(lat: float, lon: float, count: int = CELLS_PER_TOWN) -> list[tuple[float, float]]:
    """The `count` ERA5 grid points nearest a place, nearest first."""
    base_lat, base_lon = round(lat / ERA5_STEP), round(lon / ERA5_STEP)
    shrink = math.cos(math.radians(lat))  # a degree of longitude is shorter than a degree of latitude
    candidates = [((base_lat + i) * ERA5_STEP, (base_lon + j) * ERA5_STEP) for i in range(-2, 3) for j in range(-2, 3)]
    return sorted(candidates, key=lambda n: math.hypot(n[0] - lat, (n[1] - lon) * shrink))[:count]


def _check_town_series(manifest: dict, registry: list) -> list[str]:
    """Each town's series must come from exactly the two grid cells nearest its centre."""
    if manifest.get("municipal_method") != MUNICIPAL_METHOD:
        return ["the municipal method in the manifest differs from the one in the code"]
    section = manifest.get("town_series")
    if not isinstance(section, dict) or not section:
        return ["the manifest does not define any town's weather series"]
    entries = {e["id"]: e for e in manifest.get("entries", [])}
    towns = {b.town_psgc for b in registry}
    problems = []
    for town, series in section.items():
        components = series.get("components", [])
        if town not in towns:
            problems.append(f"the manifest has a series for {town}, which is not in the registry")
            continue
        if len(components) != CELLS_PER_TOWN or any(c not in entries for c in components):
            problems.append(f"{town}: expected {CELLS_PER_TOWN} stored series, found {components}")
            continue
        cells = sorted((entries[c]["returned_lat"], entries[c]["returned_lon"]) for c in components)
        wanted = sorted(nearest_nodes(*town_centre(registry, town)))
        if cells != wanted:
            problems.append(f"{town}: the series cover the grid cells {cells}, but the two nearest its centre are {wanted}")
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
    """One town's series: the average of its two stored grid cells. The town must be named. Never calls the network."""

    def __init__(self, town_psgc: str, manifest_path: str | Path = paths.WEATHER_MANIFEST):
        self.manifest_path = Path(manifest_path)
        self.manifest = load_manifest(self.manifest_path)  # checks the definitions and the files
        series = self.manifest["town_series"].get(town_psgc)
        if series is None:
            nodes = nearest_nodes(*town_centre(load_registry(paths.BARANGAYS), town_psgc))
            raise WeatherError(f"no stored weather for town {town_psgc}; it needs the grid cells {nodes} (see model/download_weather.py)")
        self.components = [StoredOpenMeteo(c, self.manifest_path) for c in series["components"]]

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
