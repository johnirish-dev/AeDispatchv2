"""Writes tests/fixtures/shared/scoring.json: made-up case counts and weather (SYNTHETIC, real barangay
names by code) and what the Python reference makes of them for one decision week past the last case week:
weekly weather, features, probability, level, open cluster and whether the barangay is on the list.
The app must give the same.

    .venv\\Scripts\\python -m model.shared_scoring_fixture
"""

from __future__ import annotations

import csv
import json
import tempfile
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd

from model import paths
from model.cases import combine, load_weekly_counts
from model.cutoffs import level_of
from model.export import load_model, predict
from model.features import build_dataset
from model.names import TownNames, load_aliases
from model.registry import load_registry
from model.replay import case_panel
from model.spatial import load_adjacency
from model.towns import load_towns
from model.weather import average_daily, weekly_weather
from model.week_calendar import WeekCalendar

FILE = paths.ROOT / "tests" / "fixtures" / "shared" / "scoring.json"
DARAGA, LEGAZPI = "0500503000", "0500506000"
FIRST_WEEK, LAST_WEEK, DELAY = "2026-W01", "2026-W20", 2
LEVELS = ("moderate", "elevated", "high")


def _weather(calendar: WeekCalendar) -> list[pd.DataFrame]:
    """Two made-up daily series from the start of W13 to three days into W22."""
    start, end = calendar.weeks[calendar.index("2026-W13")].start, calendar.weeks[calendar.index("2026-W22")].start
    days = [start + timedelta(days=i) for i in range((end - start).days + 3)]
    series = []
    for shift in (0.0, 0.7):
        series.append(pd.DataFrame({
            "date": [d.isoformat() for d in days],
            "precip_mm": [round((i * 7 % 13) * 1.3 + shift, 2) for i in range(len(days))],
            "tmean_c": [round(25.0 + (i % 9) * 0.4 + shift, 2) for i in range(len(days))],
            "tmin_c": [round(22.0 + (i % 5) * 0.3 + shift, 2) for i in range(len(days))],
            "tmax_c": [round(29.0 + (i % 7) * 0.5 + shift, 2) for i in range(len(days))],
        }))
    return series


def _counts(codes: list[str], weeks: list[str], town: str) -> tuple[list, list]:
    """(barangay totals, purok rows) as [psgc, week, cases] and [psgc, week, purok, cases]."""
    totals, puroks = [], []
    for i, code in enumerate(codes):
        for w, week in enumerate(weeks):
            n = max(0, (i * 7 + w * 3) % 11 - 8)
            if town == DARAGA and i == 0 and w >= 16:  # puroks, then only a total in the last week
                if w == len(weeks) - 1:
                    totals.append([code, week, 2])
                else:
                    puroks += [[code, week, "1", 1], [code, week, "2", 1]]
                continue
            if town == DARAGA and i == 1 and w >= 16:  # three cases split over two puroks: no cluster
                puroks += [[code, week, "1", 1], [code, week, "2", 1 if w == len(weeks) - 1 else 0]]
                continue
            if town == DARAGA and i == 3:  # reported puroks once, then only totals: possible, not confirmed
                if w == 9:
                    puroks.append([code, week, "1", 1])
                elif w == len(weeks) - 1:
                    totals.append([code, week, 4])
                continue
            if town == DARAGA and i == 4 and w >= 16:  # one purok written two ways: together they make 3
                puroks.append([code, week, "1A" if w < len(weeks) - 1 else " 1a ", 2 if w < len(weeks) - 1 else 1])
                continue
            if town == DARAGA and i == 2 and w >= 18:  # a barangay with a clear cluster and a high score
                n = 6
            if n:
                totals.append([code, week, n])
    return totals, puroks


def build() -> dict:
    calendar = WeekCalendar.load(paths.WEEK_CALENDAR)
    towns = load_towns()
    registry = load_registry(paths.BARANGAYS, towns)
    names = TownNames(registry, load_aliases(paths.ALIASES), towns)
    adjacency = load_adjacency(paths.ADJACENCY, registry)
    document = load_model(paths.MODELS_DIR / "SYNTHETIC_model.json")
    bounds = [document["cut_offs"][k] for k in LEVELS]
    tier1_from = LEVELS.index(document["cut_offs"]["tier1_from"]) + 1
    series = _weather(calendar)
    weekly = weekly_weather(average_daily(series), calendar)
    official = {b.psgc: b.name for b in registry}
    origin = calendar.index(LAST_WEEK) + DELAY

    variants = []
    for title, legazpi_last in (("the other town reaches the same week", LAST_WEEK), ("the other town is a week behind", "2026-W19")):
        counts, parts = {}, []
        for town, last in ((DARAGA, LAST_WEEK), (LEGAZPI, legazpi_last)):
            codes = sorted(b.psgc for b in registry if b.town_psgc == town)
            weeks = [w.label for w in calendar.weeks[calendar.index(FIRST_WEEK) : calendar.index(last) + 1]]
            totals, puroks = _counts(codes, weeks, town)
            counts[town] = {"first_week": weeks[0], "last_week": last, "totals": totals, "puroks": puroks}
            with tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / "file.csv"
                lines = [(w, official[c], "", n) for c, w, n in totals] + [(w, official[c], p, n) for c, w, p, n in puroks]
                # every week must appear, so the file's range is the intended one
                lines += [(w, official[codes[-1]], "", 0) for w in (weeks[0], last) if not any(t[:2] == [codes[-1], w] for t in totals)]
                with path.open("w", encoding="utf-8", newline="") as f:
                    csv.writer(f).writerows([("week", "barangay", "purok", "cases"), *lines])
                parts.append(load_weekly_counts(
                    path, registry=registry, names=names, calendar=calendar, data_label="SYNTHETIC", towns=[town],
                    town_list=towns, mode="sparse", reporting_delay_weeks=DELAY))
        data = combine(parts, calendar)
        rows = build_dataset(
            data, registry=registry, adjacency=adjacency, weather={DARAGA: weekly, LEGAZPI: weekly}, calendar=calendar, score_origin=origin).rows
        rows = rows[rows["town_psgc"] == DARAGA].sort_values("psgc")
        daraga = SimpleNamespace(barangay_weeks=data.barangay_weeks, purok_weeks=data.purok_weeks)
        codes = list(rows["psgc"])
        # made-up purok counts: 4 cases cannot fit the fourth one's 1 purok, and can fit the first one's 5; the third has no
        # purok in its file, and its 12 cases cannot fit its 4 puroks at 2 each: confirmed by count with no purok data
        purok_counts = {codes[0]: 5, codes[2]: 4, codes[3]: 1}
        panel = case_panel(daraga, calendar, codes, DELAY, purok_counts)
        probabilities = [predict(document, row) for row in rows[document["features"]].to_dict("records")]
        levels = level_of(np.array(probabilities), bounds)
        expected = []
        for i, (code, row) in enumerate(zip(codes, rows[document["features"]].to_dict("records"))):
            cluster = bool(panel["active"][origin, i])
            possible = bool(panel["possible"][origin, i])
            expected.append({
                "psgc": code, "features": {k: float(v) for k, v in row.items()}, "neighbours": int(rows["neighbour_count"].iloc[i]),
                "probability": probabilities[i], "level": int(levels[i]), "cluster": cluster,
                "by_count": bool(panel["by_count"][origin, i]),
                "possible_total": int(panel["total"][origin, i]) if possible else None,
                "on_list": bool(levels[i] >= tier1_from or cluster or possible),
            })
        variants.append({"title": title, "counts": counts, "expected": expected})

    return {
        "about": "SYNTHETIC: made-up cases and weather. Written by python -m model.shared_scoring_fixture.",
        "town": DARAGA, "reporting_delay_weeks": DELAY, "decision_week": calendar.weeks[origin].label,
        "weather": [frame.to_dict("records") for frame in series],
        "weekly_weather": [
            {"week": r.week_label, "precip_total_mm": r.precip_total_mm, "tmean_c": r.tmean_c} for r in weekly.itertuples(index=False)],
        "purok_counts": purok_counts,
        "variants": variants,
    }


def main() -> None:
    FILE.write_text(json.dumps(build(), indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print(f"Wrote {FILE.relative_to(paths.ROOT)}")


if __name__ == "__main__":
    main()
