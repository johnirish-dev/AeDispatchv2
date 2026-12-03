"""Builds data/registry/barangays.csv and data/registry/week_calendar.csv.

Run from the project folder:  .venv\\Scripts\\python -m model.build_registry

Reads only local files; nothing is downloaded. Stops with a list of problems if the
sources do not agree. The alias table (barangay_aliases.csv) is kept by hand and is
checked here but not written.
"""

from __future__ import annotations

from model import paths
from model.names import TownNames, load_aliases
from model.registry import build_registry, write_registry
from model.towns import load_towns
from model.week_calendar import WeekCalendar, build_calendar, write_calendar


def main() -> None:
    towns = load_towns()
    rows = build_registry(paths.CENSUS, towns)
    TownNames(rows, load_aliases(paths.ALIASES), towns)  # raises if the aliases do not fit

    paths.REGISTRY_DIR.mkdir(parents=True, exist_ok=True)
    write_registry(rows, paths.BARANGAYS)
    weeks = build_calendar()
    WeekCalendar(weeks)  # raises if the weeks are broken
    write_calendar(weeks, paths.WEEK_CALENDAR)

    for t in towns:
        mine = [b for b in rows if b.town_psgc == t.psgc]
        print(f"{t.name}: {len(mine)} barangays, population {sum(b.population for b in mine):,} ({mine[0].population_year}), area {sum(b.area_km2 for b in mine):.2f} km2")
    print(f"{len(weeks)} weeks, {weeks[0].label} ({weeks[0].start}) to {weeks[-1].label} ({weeks[-1].end}), PROVISIONAL")
    print(f"Wrote {paths.BARANGAYS.relative_to(paths.ROOT)} and {paths.WEEK_CALENDAR.relative_to(paths.ROOT)}")


if __name__ == "__main__":
    main()
