"""The methods the learned model is compared with. Each gives a score per barangay and decision
week o (higher is visited first) and uses only what was known at o, by the same `available_week`
rule as the model's features. Methods that are fitted (case-count-only, weather-only) are in
model.evaluate; here are the ones that are not.
"""

from __future__ import annotations

import math
from datetime import timedelta

import numpy as np
import pandas as pd

from model.cases import CaseData
from model.features import NEVER, _latest_known, _panel
from model.registry import Barangay
from model.week_calendar import WeekCalendar
from model.weather import WEATHER_AVAILABILITY_DELAY_WEEKS

CASE_ONLY_FEATURES = ["cases_latest", "rate_4w", "change_4w"]
WEATHER_ONLY_FEATURES = ["rain_1_4", "rain_5_8", "temp_1_4", "temp_5_8"]

# One line each; the report prints these.
DEFINITIONS = {
    "model": "L2 logistic regression on all 12 features, refitted in walk-forward folds.",
    "model_town": "The same model with one extra 0/1 town indicator.",
    "boosting": "Gradient boosting on the same 12 features and folds (benchmark, never served).",
    "case_only": "L2 logistic regression, same folds and fitting, on the barangay's own case history only: cases_latest, rate_4w, change_4w.",
    "weather_only": "L2 logistic regression, same folds and fitting, on rain_1_4, rain_5_8, temp_1_4, temp_5_8 only.",
    "last_week": "No fitting: rank by cases_latest, the barangay's count in its latest known week (week o minus the town's reporting delay).",
    "upri": "No fitting: adaptation of a city-level transmission-acceleration alarm to a barangay ranking (rule below).",
    "se1_formula": "No fitting: the SE1 fixed-weight score with only case and weather data; household, field and symptom held at what SE1 gives with no data.",
    "random": "Every barangay gets the same score, so the order is decided by the tie rule alone.",
}

# ---- UPRI transmission-acceleration detector, adapted ------------------------------------------------

UPRI_RECENT_WEEKS = 4
UPRI_GUARD_WEEKS = 2
UPRI_BASELINE_WEEKS = 26
UPRI_ON = 1.33
UPRI_OFF = 0.73
UPRI_NEEDED_WEEKS = UPRI_RECENT_WEEKS + UPRI_GUARD_WEEKS + UPRI_BASELINE_WEEKS


def upri_ratio(history: np.ndarray) -> float | None:
    """Recent mean over baseline mean for a barangay's known weekly counts (oldest first).
    Layout (assumed until checked against the protocol page): the latest 4 weeks, a gap of 2 weeks,
    and the 26 weeks before the gap. None with fewer than 32 weeks. A baseline of 0 gives infinity
    if there are recent cases, else 0."""
    if len(history) < UPRI_NEEDED_WEEKS:
        return None
    recent = float(history[-UPRI_RECENT_WEEKS:].mean())
    end = len(history) - UPRI_RECENT_WEEKS - UPRI_GUARD_WEEKS
    baseline = float(history[end - UPRI_BASELINE_WEEKS : end].mean())
    if baseline == 0:
        return math.inf if recent > 0 else 0.0
    return recent / baseline


def upri_state(on: bool, ratio: float) -> bool:
    """The alarm switches on at a ratio of 1.33 or more and off below 0.73; between, it stays as it was."""
    if ratio >= UPRI_ON:
        return True
    if ratio < UPRI_OFF:
        return False
    return on


def upri_score(on: bool, ratio: float | None) -> float:
    """One number that sorts as (alarm on before off, then ratio). No ratio yet: 0, below everything."""
    if ratio is None:
        return 0.0
    squashed = 1.0 if math.isinf(ratio) else ratio / (1.0 + ratio)
    return (3.0 if on else 1.0) + squashed


def upri_scores(data: CaseData, calendar: WeekCalendar) -> pd.DataFrame:
    """psgc, origin, score, case ("short_history", "zero_baseline_with_cases", "zero_baseline_no_cases" or "ratio")."""
    panel = _panel(data, calendar)
    records = []
    states = [False] * len(panel.codes)
    for origin in range(int(panel.first.min()), int(panel.last.max()) + 1):
        latest = _latest_known(panel, origin)
        for b, code in enumerate(panel.codes):
            if not panel.first[b] <= origin <= panel.last[b]:
                continue
            end = int(latest[b])
            history = panel.cases[int(panel.first[b]) : end + 1, b] if end >= 0 else np.empty(0)
            ratio = upri_ratio(history)
            if ratio is None:
                case = "short_history"
            else:
                states[b] = upri_state(states[b], ratio)
                baseline_zero = math.isinf(ratio) or (ratio == 0 and history[-UPRI_NEEDED_WEEKS : -UPRI_RECENT_WEEKS - UPRI_GUARD_WEEKS].sum() == 0)
                case = ("zero_baseline_with_cases" if math.isinf(ratio) else "zero_baseline_no_cases") if baseline_zero else "ratio"
            records.append((code, origin, upri_score(states[b], ratio), case))
    return pd.DataFrame(records, columns=["psgc", "origin", "score", "case"])


# ---- the SE1 fixed-weight formula --------------------------------------------------------------------

# From the SE1 model parameters (version 1).
SE1_WEIGHTS = {"weather": 0.20, "household": 0.15, "symptom": 0.10, "field": 0.25, "cases": 0.30}
# What SE1 computes with no data: the household and field priors; the symptom index has no prior and is 0.
SE1_MISSING = {"household": 0.2, "field": 0.15, "symptom": 0.0}
SE1_TEMP_CURVE = (18.0, 29.0, 34.5)  # zero, peak, zero (deg C)
SE1_TEMP_DAYS, SE1_RAIN_DAYS, SE1_RAIN_MAX_MM = 7, 14, 150.0
SE1_CASE_RATE_MAX_PER_10K, SE1_GROWTH_MAX, SE1_DENSITY_LAMBDA = 8.0, 1.0, 0.5


def _clamp01(x: float) -> float:
    return min(1.0, max(0.0, x))


def se1_weather_index(daily_temp: list[float], daily_rain: list[float]) -> float:
    """Half temperature curve (mean of the last 7 days), half rain (last 14 days, full at 150 mm)."""
    low, peak, high = SE1_TEMP_CURVE
    temps = daily_temp[-SE1_TEMP_DAYS:]
    temp_index = 0.0
    if temps:
        t = sum(temps) / len(temps)
        if low < t < high:
            temp_index = (t - low) / (peak - low) if t <= peak else (high - t) / (high - peak)
    rain_index = _clamp01(sum(daily_rain[-SE1_RAIN_DAYS:]) / SE1_RAIN_MAX_MM)
    return 0.5 * temp_index + 0.5 * rain_index


def se1_case_index(this_week: float, last_week: float, population: float) -> float:
    rate = this_week / population * 10000
    growth = (this_week - last_week) / (last_week + 1)
    return _clamp01(0.5 * (rate / SE1_CASE_RATE_MAX_PER_10K) + 0.5 * (max(0.0, growth) / SE1_GROWTH_MAX))


def se1_score(cases_index: float, weather_index: float, density_ratio: float) -> float:
    """The SE1 score in [0,1]: weighted sum of the five indices, times the density factor."""
    indices = {**SE1_MISSING, "cases": cases_index, "weather": weather_index}
    subtotal = sum(SE1_WEIGHTS[name] * indices[name] for name in SE1_WEIGHTS)
    factor = (1 + SE1_DENSITY_LAMBDA * _clamp01(density_ratio)) / (1 + SE1_DENSITY_LAMBDA)
    return _clamp01(subtotal * factor)


def se1_scores(data: CaseData, *, registry: list[Barangay], daily: dict[str, pd.DataFrame], calendar: WeekCalendar) -> pd.DataFrame:
    """psgc, origin, score. "This week" and "last week" are the latest two case weeks known at o.
    Weather ends on the last day of the latest weather week known at o (SE1 itself had no delay).
    The density ratio is against the densest barangay of the same town (SE1 had one town).
    `daily` maps a town code to its daily weather table."""
    panel = _panel(data, calendar)
    info = {b.psgc: b for b in registry}
    densest: dict[str, float] = {}
    for b in registry:
        densest[b.town_psgc] = max(densest.get(b.town_psgc, 0.0), b.population / b.area_km2)
    by_day = {t: (list(d["date"]), d["tmean_c"].tolist(), d["precip_mm"].tolist()) for t, d in daily.items()}
    position = {t: {day: i for i, day in enumerate(v[0])} for t, v in by_day.items()}
    records = []
    for origin in range(int(panel.first.min()), int(panel.last.max()) + 1):
        latest = _latest_known(panel, origin)
        week = origin - WEATHER_AVAILABILITY_DELAY_WEEKS
        last_day = (calendar.weeks[week].start + timedelta(days=6)).isoformat()
        weather = {}
        for town, (_, temps, rain) in by_day.items():
            i = position[town].get(last_day)
            if i is not None:
                start = max(0, i + 1 - SE1_RAIN_DAYS)
                weather[town] = se1_weather_index(temps[start : i + 1], rain[start : i + 1])
        for b, code in enumerate(panel.codes):
            if not panel.first[b] <= origin <= panel.last[b]:
                continue
            town, end = info[code].town_psgc, int(latest[b])
            if town not in weather:
                continue
            this = panel.cases[end, b] if end >= 0 else 0.0
            before = panel.cases[end - 1, b] if end >= 1 and panel.available[end - 1, b] < NEVER else 0.0
            before = 0.0 if math.isnan(before) else before
            score = se1_score(
                se1_case_index(this, before, info[code].population), weather[town],
                info[code].population / info[code].area_km2 / densest[town],
            )
            records.append((code, origin, score))
    return pd.DataFrame(records, columns=["psgc", "origin", "score"])
