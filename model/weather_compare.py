"""How closely do the weather series of places far apart in Daraga agree?

Evidence for the "weather stays municipal" decision. Compares the stored series (the
population-weighted centre "main", the northernmost and southernmost barangay centroids)
and Daraga's municipal series, which is the average of "main" and "south" and is the only
one the model uses. Day by day and week by week. Reads stored files only.

    .venv\\Scripts\\python -m model.weather_compare
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from model import paths
from model.weather import MUNICIPAL_METHOD, StoredMunicipalWeather, StoredOpenMeteo, WET_DAY_MM, weekly_weather
from model.week_calendar import WeekCalendar

PAIRS = [("main", "south"), ("main", "north"), ("north", "south"), ("municipal", "main"), ("municipal", "south"), ("municipal", "north")]
DAILY = [("precip_mm", "rain (mm)"), ("tmean_c", "mean temperature (C)"), ("tmin_c", "minimum temperature (C)"), ("tmax_c", "maximum temperature (C)")]
WEEKLY = [("precip_total_mm", "weekly rain total (mm)"), ("wet_days", "wet days per week"), ("tmean_c", "weekly mean temperature (C)")]


def _corr(a: pd.Series, b: pd.Series) -> float:
    if a.std() == 0 or b.std() == 0:
        return float("nan")
    return float(np.corrcoef(a, b)[0, 1])


def compare(a: pd.DataFrame, b: pd.DataFrame, columns: list[tuple[str, str]], key: str) -> list[dict]:
    merged = a.merge(b, on=key, suffixes=("_a", "_b"))
    rows = []
    for col, label in columns:
        x, y = merged[f"{col}_a"].astype(float), merged[f"{col}_b"].astype(float)
        rows.append({
            "variable": label, "n": len(merged), "correlation": _corr(x, y),
            "mean_abs_diff": float((x - y).abs().mean()), "max_abs_diff": float((x - y).abs().max()),
            "identical_share": float(np.isclose(x, y, atol=1e-9, rtol=0).mean()),
        })
    return rows


def table(rows: list[dict]) -> list[str]:
    out = ["| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |", "|---|---|---|---|---|---|"]
    for r in rows:
        corr = "n/a (no variation)" if np.isnan(r["correlation"]) else f"{r['correlation']:.3f}"
        out.append(f"| {r['variable']} | {r['n']} | {corr} | {r['mean_abs_diff']:.3f} | {r['max_abs_diff']:.2f} | {r['identical_share']:.1%} |")
    return out


def build_report() -> str:
    calendar = WeekCalendar.load(paths.WEEK_CALENDAR)
    sources = {s: StoredOpenMeteo(s) for s in ("main", "north", "south")}
    daily = {s: src.daily() for s, src in sources.items()}
    daily["municipal"] = StoredMunicipalWeather().daily()
    weekly = {s: weekly_weather(d, calendar) for s, d in daily.items()}
    manifest = sources["main"].manifest

    lines = [
        "# Weather agreement across Daraga",
        "",
        f"Source: {manifest['source']}, model `{manifest['model']}`, time zone {manifest['timezone']}, fetched {manifest['date_fetched_utc']}.",
        f"Days: {daily['main']['date'].iloc[0]} to {daily['main']['date'].iloc[-1]}. A wet day is {WET_DAY_MM:g} mm or more. {manifest['attribution']}",
        "",
        "## Daraga's municipal series (the one the model uses)",
        "",
        MUNICIPAL_METHOD,
        "",
        "## The places and the grid points Open-Meteo used",
        "",
        "| Series | Role | Requested (lat, lon) | Grid point returned (lat, lon) | Elevation (m) |",
        "|---|---|---|---|---|",
    ]
    for e in manifest["entries"]:
        lines.append(f"| {e['id']}: {e['note']} | {e['role']} | {e['requested_lat']}, {e['requested_lon']} | {e['returned_lat']}, {e['returned_lon']} | {e['returned_elevation_m']} |")
    cells = {(e["returned_lat"], e["returned_lon"]) for e in manifest["entries"]}
    lines += ["", f"The three places fall in {len(cells)} different grid point(s).", ""]
    for a, b in PAIRS:
        if "municipal" in (a, b):
            heading = f"## {a} compared with {b} (the municipal series is the average of main and south)"
        else:
            same = (sources[a].entry["returned_lat"], sources[a].entry["returned_lon"]) == (sources[b].entry["returned_lat"], sources[b].entry["returned_lon"])
            elev = f"{sources[a].entry['returned_elevation_m']:g} m and {sources[b].entry['returned_elevation_m']:g} m"
            heading = f"## {a} compared with {b}" + (f" (same grid point; elevations {elev})" if same else f" (different grid points; elevations {elev})")
        lines += [heading, "", "Daily values:", ""]
        lines += table(compare(daily[a], daily[b], DAILY, "date"))
        lines += ["", "Weekly values (complete weeks):", ""]
        lines += table(compare(weekly[a], weekly[b], WEEKLY, "week_label"))
        lines.append("")
    lines += [
        "## How to read this",
        "",
        "- The grid is about 25 km; Daraga's barangay centroids span 22 km north to south. Two places in the same grid point get the same rain, which says only that this grid cannot separate them.",
        "- Temperature is the exception: two places in the same grid point differ by a near-constant offset (about 1.9 C between main and north) while their week-to-week pattern is identical (correlation 1.000). This looks like a height adjustment: the heights differ by 291 m, and 291 m at the usual 6.5 C per km is about 1.9 C. That is an inference; the documentation read for this stage does not describe such an adjustment.",
        "- Where two places fall in different grid points, the correlation and differences above show how much the weather differs between neighbouring cells. High weekly agreement supports using one municipal series; it is not independent evidence about the true weather in each barangay.",
        "- The model uses the municipal series, the average of `main` and `south`, because Daraga's population-weighted centre (13.13 N) lies almost midway between those two grid cells and neither cell alone represents it.",
        "- The municipal series differs from each of its two cells by exactly half the difference between them (for example 5.9 mm of weekly rain, half of 11.7 mm), by construction.",
        "- Wet days are counted on the averaged daily rain. A day with 1.6 mm in one cell and 0.0 mm in the other averages 0.8 mm and is not a wet day, so the municipal wet-day count is not the average of the two cells' counts.",
        "- Limits: ERA5 is about 25 km, so one grid cell is wider than most of Daraga, and none of these comparisons shows the true weather in each barangay. Averaging two cells is a simple compromise, not a measurement.",
        "",
    ]
    return "\n".join(lines)


def main() -> None:
    report = build_report()
    (paths.WEATHER_DIR / "comparison.md").write_text(report, encoding="utf-8", newline="\n")
    print(report)


if __name__ == "__main__":
    main()
