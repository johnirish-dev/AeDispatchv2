"""A SYNTHETIC demo file: the usual made-up history, with one made-up outbreak at the end of it in each town.

Everything here is made up, as in model/synthetic.py, and the file name says DEMO. It exists so the cluster
map can be seen working: the outbreak starts in one barangay and reaches its neighbours one step at a time
(a barangay "step" is a shared border, from data/registry/barangay_adjacency.csv), so a week-by-week look
at the map shows it spreading. The puroks are numbered 1, 2, 3 ... as in the other synthetic file; they are
not any town's real puroks. The history before the outbreak is the same as in the main synthetic file.

The file ends at 2026-W47: the weather stored in data/weather/ covers the days the model needs for the
decision week 2026-W48, so weeks up to that one can be scored without downloading anything.

    .venv\\Scripts\\python -m model.synthetic_demo
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np

from model import paths
from model.registry import Barangay, load_registry
from model.spatial import load_adjacency
from model.synthetic import COLUMNS, DATA_LABEL, FIRST_WEEK, SETTINGS, generate, write_rows
from model.towns import load_towns
from model.week_calendar import WeekCalendar

LAST_WEEK = "2026-W47"

# Invented settings. None of them is estimated from any data.
DEMO = {
    "seed": 20261215,
    "first_week": "2026-W38",  # the outbreak begins in its first barangay
    "weeks_per_step": 1,  # weeks before the next ring of barangays starts
    "last_step": 6,  # barangays more than this many steps away are not reached
    "peak_cases_per_week": 14.0,  # in the first barangay, at the top of its curve
    "decay_per_step": 0.78,  # each step away is this much smaller
    "curve": (0.25, 0.6, 0.9, 1.0, 0.85, 0.65, 0.45, 0.3, 0.2),  # share of the peak, by week since a barangay's start
    "purok_shares": (0.5, 0.25),  # the first puroks of a barangay carry most of its cases; the rest share what is left
}


def output_path(last_week: str = LAST_WEEK) -> Path:
    return paths.SYNTHETIC_DIR / f"SYNTHETIC_DEMO_outbreak_{FIRST_WEEK}_to_{last_week}.csv"


def steps_from(adjacency, origin: str) -> dict[str, int]:
    """How many shared borders lie between the origin and each barangay (breadth-first)."""
    steps = {origin: 0}
    frontier = [origin]
    while frontier:
        nxt = []
        for code in frontier:
            for other in adjacency.neighbours(code):
                if other not in steps:
                    steps[other] = steps[code] + 1
                    nxt.append(other)
        frontier = nxt
    return steps


def origin_of(registry: list[Barangay], town: str) -> Barangay:
    """The most populous barangay of the town."""
    return max((b for b in registry if b.town_psgc == town), key=lambda b: (b.population, b.psgc))


def generate_demo(registry: list[Barangay], calendar: WeekCalendar, *, last_week: str = LAST_WEEK, demo: dict = DEMO) -> list[list[str | int]]:
    rows = generate(registry, calendar, last_week=last_week, settings=SETTINGS)
    rng = np.random.default_rng(demo["seed"])
    adjacency = load_adjacency(paths.ADJACENCY, registry)
    weeks = calendar.weeks[calendar.index(demo["first_week"]) : calendar.index(last_week) + 1]
    at = {(r[0], r[1], r[2], r[3]): i for i, r in enumerate(rows)}
    puroks: dict[tuple[str, str], list[str]] = {}
    for r in rows:
        if r[3]:
            puroks.setdefault((r[1], r[2]), [])
            if r[3] not in puroks[(r[1], r[2])]:
                puroks[(r[1], r[2])].append(r[3])
    by_psgc = {b.psgc: b for b in registry}
    for town in sorted({b.town_psgc for b in registry}):
        mine = [b.psgc for b in registry if b.town_psgc == town]
        first = origin_of(registry, town)
        steps = steps_from(adjacency.restrict(mine), first.psgc)
        for code, step in sorted(steps.items()):
            if step > demo["last_step"]:
                continue
            b = by_psgc[code]
            size = (b.population / first.population) ** 0.5
            for k, curve in enumerate(demo["curve"]):
                w = step * demo["weeks_per_step"] + k
                if w >= len(weeks):
                    break
                mean = demo["peak_cases_per_week"] * demo["decay_per_step"] ** step * size * curve
                cases = int(rng.poisson(mean))
                label = weeks[w].label
                names = puroks.get((b.town, b.name))
                if not names:
                    rows[at[(label, b.town, b.name, "")]][4] += cases
                    continue
                shares = list(demo["purok_shares"][: len(names)])
                rest = len(names) - len(shares)
                shares += [(1 - sum(shares)) / rest] * rest if rest else []
                for name, c in zip(names, rng.multinomial(cases, np.array(shares) / sum(shares))):
                    rows[at[(label, b.town, b.name, name)]][4] += int(c)
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description="Write the SYNTHETIC demo file: made-up history plus one made-up outbreak per town.")
    parser.add_argument("--until", default=LAST_WEEK)
    args = parser.parse_args()
    rows = generate_demo(load_registry(paths.BARANGAYS, load_towns()), WeekCalendar.load(paths.WEEK_CALENDAR), last_week=args.until)
    out = output_path(args.until)
    paths.SYNTHETIC_DIR.mkdir(parents=True, exist_ok=True)
    write_rows(rows, out)
    print(f"Wrote {out.relative_to(paths.ROOT)}: {len(rows):,} rows, {sum(int(r[4]) for r in rows):,} cases. SYNTHETIC, made-up numbers.")


if __name__ == "__main__":
    main()
