"""Small made-up inputs for the model tests: a few barangays in two towns, with different date
ranges and reporting delays, and made-up weather. Nothing here is real data."""

from __future__ import annotations

import csv
from pathlib import Path

import numpy as np
import pandas as pd

from model.cases import combine, load_weekly_counts
from model.features import Settings, build_dataset
from model.names import TownNames
from model.registry import Barangay
from model.spatial import Adjacency
from model.towns import Town
from model.week_calendar import WeekCalendar
from model import paths

CALENDAR = WeekCalendar.load(paths.WEEK_CALENDAR)
D, L = "0500503000", "0500506000"
START = CALENDAR.index("2023-W01")


def barangay(code: str, town: str, population: int, area: float = 2.0) -> Barangay:
    return Barangay(code, f"Place {code[-4:]}", 13.1, 123.7, area, "test", population, 2020, "test", town, "Town A" if town == D else "Town B")


REGISTRY = [
    barangay("0500503001", D, 2000), barangay("0500503002", D, 4000), barangay("0500503003", D, 1000),
    barangay("0500506001", L, 3000), barangay("0500506002", L, 5000),
]
TOWNS = [Town(D, "Town A", (), 3, 7000, "test", "", "", 1), Town(L, "Town B", (), 2, 8000, "test", "", "", None)]
# a line of neighbours that crosses the town border between ...003 and ...6001
PAIRS = [("0500503001", "0500503002"), ("0500503002", "0500503003"), ("0500503003", "0500506001"), ("0500506001", "0500506002")]
ADJACENCY = Adjacency(
    [b.psgc for b in REGISTRY],
    [{"psgc_a": a, "psgc_b": b, "gap_m": 0, "shared_edge_m": 1, "kind": "edge", "basis": "test"} for a, b in PAIRS],
)


def weather_table(weeks: int = 170, *, delay: int = 1, shift: float = 0.0) -> pd.DataFrame:
    rows = []
    for i in range(START - 12, START + weeks):
        rows.append({
            "week_label": CALENDAR.weeks[i].label, "precip_total_mm": float((i * 7) % 50) + shift, "tmean_c": 25.0 + (i % 5) * 0.5 + shift,
            "available_week": CALENDAR.weeks[i + delay].label,
        })
    return pd.DataFrame(rows)


def case_counts(town: str, first: int, weeks: int, seed: int = 0) -> dict[tuple[str, int], int]:
    rng = np.random.default_rng(seed)
    return {(b.psgc, w): int(rng.poisson(1.2)) for w in range(first, first + weeks) for b in REGISTRY if b.town_psgc == town}


def load_town(tmp_path: Path, town: str, counts: dict, *, delay: int, name: str, puroks: bool = False):
    path = tmp_path / name
    registry = {b.psgc: b for b in REGISTRY}
    with open(path, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["week", "barangay", "purok", "cases"])
        for (code, week), n in sorted(counts.items()):
            w.writerow([CALENDAR.weeks[week].label, registry[code].name, "Purok 1" if puroks else "", n])
    return load_weekly_counts(
        path, registry=REGISTRY, names=TownNames(REGISTRY), calendar=CALENDAR, data_label="SYNTHETIC",
        towns=[town], town_list=TOWNS, reporting_delay_weeks=delay,
    )


def two_towns(tmp_path: Path, d_counts: dict | None = None, l_counts: dict | None = None):
    """Town A: weeks 0 to 129 with a 2-week delay. Town B: weeks 20 to 149 with a 3-week delay."""
    d_counts = case_counts(D, START, 130, 1) if d_counts is None else d_counts
    l_counts = case_counts(L, START + 20, 130, 2) if l_counts is None else l_counts
    parts = [load_town(tmp_path, D, d_counts, delay=2, name="d.csv"), load_town(tmp_path, L, l_counts, delay=3, name="l.csv")]
    return combine(parts, CALENDAR)


def weather_both(**kw) -> dict[str, pd.DataFrame]:
    return {D: weather_table(**kw), L: weather_table(shift=1.0, **kw)}


def dataset(data, weather=None, settings: Settings = Settings()):
    return build_dataset(data, registry=REGISTRY, adjacency=ADJACENCY, weather=weather or weather_both(), calendar=CALENDAR, settings=settings)
