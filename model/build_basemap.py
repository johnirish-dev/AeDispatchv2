"""Builds data/basemap/basemap.json, the roads, rivers and coast the cluster map draws under the barangay outlines.

It reads only the raw OpenStreetMap files in data/basemap/raw/ (downloaded once, on 2026-12-15, from the public
Overpass service for the bounding box of the two towns; the exact queries are in the manifest) and uses no network.
Each way is simplified (about 8 m) and its coordinates are rounded to 5 decimals (about 1 m). Nothing else is added.

Left out on purpose: tertiary and smaller roads, streams, and every name. The map needs the main shape of the land,
not a street map, and a smaller file.

    .venv\\Scripts\\python -m model.build_basemap
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from shapely.geometry import LineString

from model import paths

BASEMAP_DIR = paths.DATA / "basemap"
RAW_DIR = BASEMAP_DIR / "raw"
OUTPUT = BASEMAP_DIR / "basemap.json"
MANIFEST = BASEMAP_DIR / "manifest.json"

BOX = (12.98, 123.60, 13.255, 123.852)  # south, west, north, east: both towns with a margin
ENDPOINT = "https://overpass-api.de/api/interpreter"
FETCHED = "2026-12-15"
SIMPLIFY_DEGREES = 0.00007  # about 8 m
DECIMALS = 5
MIN_LENGTH_DEGREES = 0.0005  # drops ways shorter than about 55 m
KINDS = ("road_major", "road_secondary", "river", "canal", "coast")

_BOX_TEXT = f"({BOX[0]},{BOX[1]},{BOX[2]},{BOX[3]})"
SOURCES = [
    {
        "file": "openstreetmap_main_roads_2026-12-15.json",
        "what": "motorway, trunk, primary and secondary roads",
        "query": f'[out:json][timeout:100];way["highway"~"^(motorway|trunk|primary|secondary)$"]{_BOX_TEXT};out geom tags;',
    },
    {
        "file": "openstreetmap_rivers_and_coast_2026-12-15.json",
        "what": "rivers, canals and the coastline",
        "query": f'[out:json][timeout:100];(way["waterway"~"^(river|canal)$"]{_BOX_TEXT};way["natural"="coastline"]{_BOX_TEXT};);out geom tags;',
    },
]

ATTRIBUTION = "© OpenStreetMap contributors"
LICENCE = "Open Database Licence 1.0 (https://opendatacommons.org/licenses/odbl/1-0/)"


class BasemapError(ValueError):
    pass


def kind_of(tags: dict[str, str]) -> str | None:
    highway, waterway = tags.get("highway"), tags.get("waterway")
    if highway in ("motorway", "trunk", "primary"):
        return "road_major"
    if highway == "secondary":
        return "road_secondary"
    if waterway in ("river", "canal"):
        return waterway
    if tags.get("natural") == "coastline":
        return "coast"
    return None


def lines_from(raw: bytes) -> tuple[list[dict], str]:
    """The simplified lines of one raw file, and the time of the OpenStreetMap data it was made from."""
    info = json.loads(raw)
    lines = []
    for element in info["elements"]:
        kind = kind_of(element.get("tags", {}))
        geometry = element.get("geometry") or []
        if kind is None or len(geometry) < 2:
            continue
        line = LineString([(p["lon"], p["lat"]) for p in geometry])
        if line.length < MIN_LENGTH_DEGREES:
            continue
        simple = line.simplify(SIMPLIFY_DEGREES, preserve_topology=False)
        points = [[round(x, DECIMALS), round(y, DECIMALS)] for x, y in simple.coords]
        if len(points) >= 2:
            lines.append({"kind": kind, "points": points})
    return lines, info["osm3s"]["timestamp_osm_base"]


def build(raw_dir: Path = RAW_DIR) -> tuple[dict, dict]:
    """The basemap and its manifest, from the raw files alone."""
    lines: list[dict] = []
    entries = []
    for source in SOURCES:
        raw = (raw_dir / source["file"]).read_bytes()
        found, osm_time = lines_from(raw)
        lines += found
        entries.append({**source, "file": f"raw/{source['file']}", "sha256": hashlib.sha256(raw).hexdigest(), "bytes": len(raw),
                        "date_fetched": FETCHED, "osm_data_timestamp_utc": osm_time, "ways_kept": len(found)})
    basemap = {"box_south_west_north_east": list(BOX), "lines": lines}
    text = json.dumps(basemap, separators=(",", ":"), ensure_ascii=False) + "\n"
    manifest = {
        "source": "OpenStreetMap, through the public Overpass service",
        "endpoint": ENDPOINT,
        "attribution": ATTRIBUTION,
        "licence": LICENCE,
        "method": f"Each way is simplified to about {SIMPLIFY_DEGREES * 111_000:.0f} m and rounded to {DECIMALS} decimals; ways under about 55 m are dropped. Nothing is added or renamed.",
        "left_out": "tertiary and smaller roads, streams, and all names; the coastline is a line only (no land or sea fill)",
        "entries": entries,
        "output": {"file": "basemap.json", "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(), "lines": len(lines),
                   "by_kind": {k: sum(1 for x in lines if x["kind"] == k) for k in KINDS}},
    }
    return basemap, manifest


def main() -> None:
    basemap, manifest = build()
    OUTPUT.write_text(json.dumps(basemap, separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    MANIFEST.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print(f"Wrote {OUTPUT.relative_to(paths.ROOT)}: {manifest['output']['lines']} lines {manifest['output']['by_kind']}, {OUTPUT.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
