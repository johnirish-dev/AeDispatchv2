"""One-time download of daily weather from the Open-Meteo historical API.

This is the ONLY module in model/ that uses the network. Everything else reads the stored
files (see model/weather.py), and the tests fail if any other module imports network code.

    .venv\\Scripts\\python -m model.download_weather --check-model-parameter
    .venv\\Scripts\\python -m model.download_weather --confirm

Nothing about the project or the people in it is sent: only a coordinate, a date range and
the variable names, with a generic client name. No key or email is needed for non-commercial
use. The raw responses are saved unchanged in data/weather/raw/ and described in
data/weather/manifest.json (model, time zone, requested and returned coordinates, date
fetched, latest date available, licence, SHA-256).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from model import paths
from model.registry import load_registry
from model.weather import (
    ATTRIBUTION, DAILY_VARIABLES, FIRST_DATE, LICENCE, MODEL, MUNICIPAL_COMPONENTS, MUNICIPAL_ID, MUNICIPAL_METHOD, TIMEZONE,
    WeatherError, parse_daily,
)

ENDPOINT = "https://archive-api.open-meteo.com/v1/archive"
CLIENT_NAME = "weather-download-script"
COMPARISON_BARANGAYS = ("north", "south")  # the northernmost and southernmost centroids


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


def points() -> list[dict]:
    """The three places to download: the population-weighted centre, and the north and south extremes."""
    registry = load_registry(paths.BARANGAYS)
    total = sum(b.population for b in registry)
    north = max(registry, key=lambda b: b.lat)
    south = min(registry, key=lambda b: b.lat)
    return [
        {"id": "main", "role": "model input (used by the model)", "lat": sum(b.lat * b.population for b in registry) / total,
         "lon": sum(b.lon * b.population for b in registry) / total, "note": "population-weighted average of the 54 barangay centroids"},
        {"id": "north", "role": "comparison only", "lat": north.lat, "lon": north.lon, "note": f"northernmost centroid: {north.name} ({north.psgc})"},
        {"id": "south", "role": "comparison only", "lat": south.lat, "lon": south.lon, "note": f"southernmost centroid: {south.name} ({south.psgc})"},
    ]


def check_model_parameter() -> None:
    """Two tiny requests: a real model name must work and an invalid one must be refused,
    which shows the `models` parameter is recognised. Nothing is saved."""
    p = points()[0]
    start, end = "2020-01-01", "2020-01-03"
    good = json.loads(fetch(request_url(p["lat"], p["lon"], start, end)))
    print(f"models=era5: {len(good['daily']['time'])} days, grid point {good['latitude']}, {good['longitude']}, daily keys {sorted(good['daily'])}")
    try:
        fetch(request_url(p["lat"], p["lon"], start, end, model="not_a_model"))
        print("models=not_a_model: ACCEPTED, so the `models` parameter may be ignored. Do not rely on it.")
        sys.exit(1)
    except urllib.error.HTTPError as e:
        print(f"models=not_a_model: refused (HTTP {e.code}): {e.read().decode('utf-8', 'replace')[:200]}")


def download() -> None:
    fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    requested_end = (date.today() - timedelta(days=1)).isoformat()
    raw_dir = paths.WEATHER_DIR / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    if paths.WEATHER_MANIFEST.exists():
        sys.exit(f"{paths.WEATHER_MANIFEST} already exists. The download runs once; delete it deliberately to run again.")

    entries = []
    for p in points():
        url = request_url(p["lat"], p["lon"], FIRST_DATE, requested_end)
        print(f"{p['id']}: {url}")
        body = fetch(url)
        info = json.loads(body)
        daily = parse_daily(info, source=p["id"])  # raises on gaps or missing values inside the series
        name = f"open-meteo_{p['id']}_{MODEL}_{FIRST_DATE}_to_{requested_end}.json"
        (raw_dir / name).write_bytes(body)  # exactly the bytes received
        entries.append({
            "id": p["id"], "role": p["role"], "note": p["note"], "file": f"raw/{name}",
            "sha256": hashlib.sha256(body).hexdigest(), "request_url": url,
            "requested_lat": round(p["lat"], 4), "requested_lon": round(p["lon"], 4),
            "returned_lat": info["latitude"], "returned_lon": info["longitude"], "returned_elevation_m": info.get("elevation"),
            "model": MODEL, "timezone": TIMEZONE, "timezone_returned": info.get("timezone"),
            "requested_start": FIRST_DATE, "requested_end": requested_end,
            "first_date": daily["date"].iloc[0], "last_date_available": daily["date"].iloc[-1], "days": len(daily),
            "units": info.get("daily_units"),
        })
        print(f"   saved {name}: {len(daily)} days, {daily['date'].iloc[0]} to {daily['date'].iloc[-1]}, grid point {info['latitude']}, {info['longitude']}")

    manifest = {
        "source": "Open-Meteo Historical Weather API", "endpoint": ENDPOINT, "date_fetched_utc": fetched_at,
        "model": MODEL, "timezone": TIMEZONE, "variables": list(DAILY_VARIABLES),
        "licence": LICENCE, "attribution": ATTRIBUTION,
        "municipal_series": {"id": MUNICIPAL_ID, "components": list(MUNICIPAL_COMPONENTS), "method": MUNICIPAL_METHOD},
        "terms_note": "Free use is for non-commercial purposes only; a commercial deployment needs a paid plan or another source.",
        "entries": entries,
    }
    paths.WEATHER_MANIFEST.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {paths.WEATHER_MANIFEST.relative_to(paths.ROOT)}")


def main() -> None:
    parser = argparse.ArgumentParser(description="One-time download of daily weather from Open-Meteo.")
    parser.add_argument("--check-model-parameter", action="store_true", help="two tiny requests that show the `models` parameter is recognised")
    parser.add_argument("--confirm", action="store_true", help="run the download (once)")
    args = parser.parse_args()
    if args.check_model_parameter:
        check_model_parameter()
    elif args.confirm:
        try:
            download()
        except WeatherError as e:
            sys.exit(f"The download was not saved as a complete series: {e}")
    else:
        parser.print_help()
        print("\nNothing was downloaded. Pass --confirm to run the download.")


if __name__ == "__main__":
    main()
