"""SYNTHETIC weekly dengue counts for the registered towns, in the same file format as real case data.

Every number this module produces is made up. It exists so the loaders, features, model and
evaluation can be built and tested before the real case history arrives. Synthetic results show
that the code works, never that the method works, and they are never reported as findings.

How the counts are made (all settings below are invented, not estimated from any data):
- a baseline proportional to each barangay's 2020 population,
- a yearly seasonal curve and a random strength for each year,
- a few outbreaks a year that start in one barangay and spread to nearby barangays (by
  centroid distance) with a lag. Because of this, neighbour features will look useful on
  synthetic data by construction,
- for a few barangays in each town, the counts are split over made-up puroks.
Outbreaks can cross a town border, since only distance decides how they spread.

The same seed and settings always give the same file.
"""

from __future__ import annotations

import argparse
import csv
import math
from datetime import date
from pathlib import Path

import numpy as np

from model import paths
from model.registry import Barangay, load_registry
from model.week_calendar import WeekCalendar

DATA_LABEL = "SYNTHETIC"
FIRST_WEEK = "2019-W01"

# Invented settings. Changing any of them changes the file; none of them is a finding.
SETTINGS = {
    "seed": 20261201,
    "baseline_cases_per_1000_per_week": 0.03,
    "season_peak_iso_week": 32,
    "season_strength": 1.2,  # weekly rate is multiplied by exp(strength * cos(distance from peak)) / normaliser
    "year_strength_sd": 0.35,  # log-normal spread of how strong each year is
    "noise_shape": 4.0,  # gamma noise on the weekly rate (smaller = noisier)
    "outbreaks_per_year": (2, 5),
    "outbreak_start_iso_weeks": (18, 44),
    "outbreak_duration_weeks": (4, 10),
    "outbreak_peak_multiplier": (3.0, 9.0),
    "spread_radius_km": 4.0,
    "spread_scale_km": 1.5,
    "spread_lag_weeks_per_km": 0.6,
    "purok_barangays": 6,  # the most populous barangays of each town get purok-level rows
    "puroks_per_barangay": (4, 8),
}

COLUMNS = ["week", "municipality", "barangay", "purok", "cases", "data_label"]


def distance_km(a: Barangay, b: Barangay) -> float:
    """Great-circle distance between two centroids."""
    lat1, lon1, lat2, lon2 = map(math.radians, (a.lat, a.lon, b.lat, b.lon))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371.0 * math.asin(math.sqrt(h))


def generate(
    registry: list[Barangay],
    calendar: WeekCalendar,
    *,
    first_week: str = FIRST_WEEK,
    last_week: str,
    settings: dict = SETTINGS,
) -> list[list[str | int]]:
    """Rows in the case file format (week, municipality, barangay, purok, cases, data_label), every barangay every week."""
    s = settings
    rng = np.random.default_rng(s["seed"])
    weeks = calendar.weeks[calendar.index(first_week) : calendar.index(last_week) + 1]
    n = len(registry)
    population = np.array([b.population for b in registry], dtype=float)
    dist = np.array([[distance_km(a, b) for b in registry] for a in registry])

    # Seasonal multiplier by ISO week number, scaled so the yearly average is about 1.
    iso_week = np.array([int(w.label[-2:]) for w in weeks])
    angle = 2 * math.pi * (iso_week - s["season_peak_iso_week"]) / 52.0
    season = np.exp(s["season_strength"] * np.cos(angle))
    season /= np.exp(s["season_strength"] * np.cos(2 * math.pi * (np.arange(1, 53) - s["season_peak_iso_week"]) / 52.0)).mean()

    years = sorted({w.label[:4] for w in weeks})
    year_strength = {y: float(rng.lognormal(0.0, s["year_strength_sd"])) for y in years}
    multiplier = np.ones((len(weeks), n))

    # Outbreaks: an epicentre (more likely in populous barangays), a bump over a few weeks,
    # spreading to barangays within the radius, weaker and later with distance.
    week_index = {w.label: i for i, w in enumerate(weeks)}
    for year in years:
        for _ in range(int(rng.integers(s["outbreaks_per_year"][0], s["outbreaks_per_year"][1] + 1))):
            centre = int(rng.choice(n, p=population / population.sum()))
            start_week = int(rng.integers(s["outbreak_start_iso_weeks"][0], s["outbreak_start_iso_weeks"][1] + 1))
            duration = int(rng.integers(s["outbreak_duration_weeks"][0], s["outbreak_duration_weeks"][1] + 1))
            peak = float(rng.uniform(*s["outbreak_peak_multiplier"]))
            start_label = f"{year}-W{start_week:02d}"
            if start_label not in week_index:
                continue
            start = week_index[start_label]
            shape = np.sin(np.linspace(0, math.pi, duration + 2)[1:-1])  # rises and falls
            for j in range(n):
                d = dist[centre, j]
                if d > s["spread_radius_km"]:
                    continue
                strength = (peak - 1.0) * math.exp(-d / s["spread_scale_km"])
                lag = int(round(d * s["spread_lag_weeks_per_km"]))
                for k, value in enumerate(shape):
                    t = start + lag + k
                    if t < len(weeks):
                        multiplier[t, j] += strength * value

    base = population / 1000.0 * s["baseline_cases_per_1000_per_week"]
    rows: list[list[str | int]] = []
    order = np.argsort(population)[::-1]
    purok_set: set[int] = set()
    for town in sorted({b.town_psgc for b in registry}):
        purok_set |= {int(i) for i in [i for i in order if registry[i].town_psgc == town][: s["purok_barangays"]]}
    purok_weights = {}
    for i in sorted(purok_set):
        count = int(rng.integers(s["puroks_per_barangay"][0], s["puroks_per_barangay"][1] + 1))
        purok_weights[i] = rng.dirichlet(np.full(count, 3.0))

    for t, w in enumerate(weeks):
        rate = base * season[t] * year_strength[w.label[:4]] * multiplier[t]
        rate = rate * rng.gamma(s["noise_shape"], 1.0 / s["noise_shape"], size=n)
        counts = rng.poisson(rate)
        for i, b in enumerate(registry):
            if i in purok_set:
                split = rng.multinomial(int(counts[i]), purok_weights[i])
                for k, c in enumerate(split, start=1):
                    rows.append([w.label, b.town, b.name, f"Purok {k}", int(c), DATA_LABEL])
            else:
                rows.append([w.label, b.town, b.name, "", int(counts[i]), DATA_LABEL])
    return rows


def write_rows(rows: list[list[str | int]], path: str | Path) -> None:
    with open(path, "w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(COLUMNS)
        writer.writerows(rows)


def output_path(first_week: str, last_week: str) -> Path:
    return paths.SYNTHETIC_DIR / f"SYNTHETIC_weekly_cases_{first_week}_to_{last_week}.csv"


def main() -> None:
    parser = argparse.ArgumentParser(description="Write SYNTHETIC weekly case counts for the registered towns.")
    parser.add_argument("--until", help="last week, e.g. 2026-W48 (default: the last complete week)")
    args = parser.parse_args()
    calendar = WeekCalendar.load(paths.WEEK_CALENDAR)
    last = args.until or calendar.weeks[calendar.index(calendar.week_of(date.today()).label) - 1].label  # the current week is not finished
    rows = generate(load_registry(paths.BARANGAYS), calendar, last_week=last)
    paths.SYNTHETIC_DIR.mkdir(parents=True, exist_ok=True)
    out = output_path(FIRST_WEEK, last)
    write_rows(rows, out)
    print(f"Wrote {out.relative_to(paths.ROOT)}: {len(rows):,} rows, {sum(int(r[4]) for r in rows):,} cases. SYNTHETIC, made-up numbers.")


if __name__ == "__main__":
    main()
