"""Downloads daily weather from the Open-Meteo historical API, only for grid cells not yet stored.

This is the ONLY module in model/ that uses the network. Everything else reads the stored
files (see model/weather.py), and the tests fail if any other module imports network code.

    .venv\\Scripts\\python -m model.download_weather              (says what is missing; no network)
    .venv\\Scripts\\python -m model.download_weather --confirm    (downloads the missing cells)

Each town uses the two ERA5 grid cells nearest its population-weighted centre. A cell that is
already stored is reused, never downloaded again; a new cell is asked for at the cell's own
coordinate, for the same dates as the stored series. The first download (Daraga, 2026-12-02) was
made at barangay points; its request addresses are recorded in the manifest.

Nothing about the project or the people in it is sent: only a coordinate, a date range and the
variable names, with a generic client name. No key or email is needed for non-commercial use.
Raw responses are saved unchanged in data/weather/raw/.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone

from model import paths
from model.registry import load_registry
from model.towns import load_towns
from model.weather import DAILY_VARIABLES, MODEL, TIMEZONE, WeatherError, nearest_nodes, parse_daily, town_centre

ENDPOINT = "https://archive-api.open-meteo.com/v1/archive"
CLIENT_NAME = "weather-download-script"


def request_url(lat: float, lon: float, start: str, end: str, model: str = MODEL) -> str:
    query = {
        "latitude": f"{lat:.4f}",
        "longitude": f"{lon:.4f}",
        "start_date": start,
        "end_date": end,
        "daily": ",".join(DAILY_VARIABLES),
        "timezone": TIMEZONE,
        "models": model,
    }
    return f"{ENDPOINT}?{urllib.parse.urlencode(query, safe=',')}"


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": CLIENT_NAME})
    with urllib.request.urlopen(req, timeout=120) as response:  # noqa: S310 (fixed https URL)
        return response.read()


def plan(manifest: dict, registry: list, towns: list) -> tuple[dict[str, list[str]], list[tuple[float, float]]]:
    """For every town: which stored series cover its two grid cells; and the cells nobody has yet.
    Where several series share a cell, the one already used by a town, or else the first listed, is chosen."""
    by_cell: dict[tuple[float, float], str] = {}
    used = [c for s in manifest.get("town_series", {}).values() for c in s["components"]]
    for e in sorted(manifest.get("entries", []), key=lambda e: e["id"] not in used):
        by_cell.setdefault((e["returned_lat"], e["returned_lon"]), e["id"])
    series: dict[str, list[str]] = {}
    missing: list[tuple[float, float]] = []
    for town in towns:
        cells = nearest_nodes(*town_centre(registry, town.psgc))
        if all(c in by_cell for c in cells):
            series[town.psgc] = [by_cell[c] for c in cells]
        missing += [c for c in cells if c not in by_cell and c not in missing]
    return series, missing


def node_id(cell: tuple[float, float]) -> str:
    return f"cell_{cell[0]:.2f}_{cell[1]:.2f}"


def download(manifest: dict, missing: list[tuple[float, float]]) -> dict:
    """Fetches the missing cells and returns the manifest with them added."""
    raw_dir = paths.WEATHER_DIR / "raw"
    start, end = manifest["entries"][0]["requested_start"], manifest["entries"][0]["requested_end"]
    for lat, lon in missing:
        url = request_url(lat, lon, start, end)
        print(url)
        body = fetch(url)
        info = json.loads(body)
        daily = parse_daily(info, source=node_id((lat, lon)))  # raises on gaps or missing values inside the series
        if (info["latitude"], info["longitude"]) != (lat, lon):
            raise WeatherError(f"asked for the cell {lat}, {lon} but received {info['latitude']}, {info['longitude']}")
        name = f"open-meteo_{node_id((lat, lon))}_{MODEL}_{start}_to_{end}.json"
        (raw_dir / name).write_bytes(body)  # exactly the bytes received
        manifest["entries"].append({
            "id": node_id((lat, lon)), "role": "grid cell", "note": f"ERA5 grid cell {lat}, {lon}", "file": f"raw/{name}",
            "sha256": hashlib.sha256(body).hexdigest(), "request_url": url, "requested_lat": lat, "requested_lon": lon,
            "returned_lat": info["latitude"], "returned_lon": info["longitude"], "returned_elevation_m": info.get("elevation"),
            "model": MODEL, "timezone": TIMEZONE, "timezone_returned": info.get("timezone"),
            "requested_start": start, "requested_end": end, "date_fetched_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "first_date": daily["date"].iloc[0], "last_date_available": daily["date"].iloc[-1], "days": len(daily),
            "units": info.get("daily_units"),
        })
    return manifest


def run(confirm: bool) -> None:
    manifest = json.loads(paths.WEATHER_MANIFEST.read_text(encoding="utf-8"))
    registry, towns = load_registry(paths.BARANGAYS), load_towns()
    _, missing = plan(manifest, registry, towns)
    if missing and not confirm:
        print(f"Grid cells not stored yet: {missing}. Nothing was downloaded; pass --confirm to fetch them.")
        return
    if missing:
        manifest = download(manifest, missing)
    series, still = plan(manifest, registry, towns)
    names = {t.psgc: t.name for t in towns}
    updated = {code: {"name": names[code], "components": parts} for code, parts in sorted(series.items())}
    if not missing and updated == manifest.get("town_series"):
        print("Every town's grid cells are stored. Nothing to download.")
        return
    manifest["town_series"] = updated
    paths.WEATHER_MANIFEST.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {paths.WEATHER_MANIFEST.relative_to(paths.ROOT)}" + (f"; still missing: {still}" if still else ""))


def main() -> None:
    parser = argparse.ArgumentParser(description="Download daily weather for grid cells not yet stored.")
    parser.add_argument("--confirm", action="store_true", help="download the missing cells")
    args = parser.parse_args()
    try:
        run(args.confirm)
    except WeatherError as e:
        sys.exit(f"The download was not saved as a complete series: {e}")


if __name__ == "__main__":
    main()
