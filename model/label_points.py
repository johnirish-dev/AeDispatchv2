"""Label points: one point inside every barangay's outline, where the map draws its bubble.

The registry centroid (barangays.csv) is the middle of the area, which for a curved or L-shaped barangay can
lie outside it. The label point is shapely's representative_point of the outline, which always lies inside
the shape. It is kept in its own file, data/registry/barangay_label_points.csv, with its source, and is used
only to place the bubble and the name on the cluster map. Everything else keeps the centroid.

Run from the project folder:  .venv\\Scripts\\python -m model.build_label_points
Reads only local files; nothing is downloaded.
"""

from __future__ import annotations

import csv
import json
from pathlib import Path

from shapely.geometry import Point, shape

from model import paths
from model.registry import Barangay, is_psgc, load_registry, pad_psgc
from model.towns import Town, load_towns

LABEL_POINTS = paths.REGISTRY_DIR / "barangay_label_points.csv"
COLUMNS = ["psgc", "name", "lat", "lon", "source"]
DECIMALS = 6  # about 0.1 m


class LabelPointError(ValueError):
    pass


def source_of(town: Town) -> str:
    return f"shapely representative_point of the outline in {town.boundary_file} (faeldon/philippines-json-maps, PSGC 3Q 2026, MIT)"


def build_label_points(registry: list[Barangay], towns: list[Town]) -> list[dict[str, str]]:
    """One row per registered barangay, in registry order. Stops, listing every problem, if an outline is missing."""
    problems: list[str] = []
    rows = []
    for town in towns:
        with open(town.boundary_path(), encoding="utf-8") as f:
            features = json.load(f).get("features", [])
        outlines = {}
        for feature in features:
            raw = str(feature.get("properties", {}).get("adm4_psgc", "")).strip()
            psgc = pad_psgc(raw) if raw.isdigit() else raw
            if is_psgc(psgc):
                outlines[psgc] = shape(feature["geometry"])
        for b in (b for b in registry if b.town_psgc == town.psgc):
            geometry = outlines.get(b.psgc)
            if geometry is None:
                problems.append(f"{b.psgc} ({b.name}) has no outline in {town.boundary_file}")
                continue
            point = geometry.representative_point()
            lon, lat = round(point.x, DECIMALS), round(point.y, DECIMALS)
            if not geometry.covers(Point(lon, lat)):
                problems.append(f"{b.psgc} ({b.name}): the label point is outside the outline after rounding")
                continue
            rows.append({"psgc": b.psgc, "name": b.name, "lat": f"{lat:.{DECIMALS}f}", "lon": f"{lon:.{DECIMALS}f}", "source": source_of(town)})
    if problems:
        raise LabelPointError("\n  - ".join(["The label points could not be built:"] + problems))
    return rows


def write_label_points(rows: list[dict[str, str]], path: str | Path = LABEL_POINTS) -> None:
    with open(path, "w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def main() -> None:
    towns = load_towns()
    rows = build_label_points(load_registry(paths.BARANGAYS, towns), towns)
    write_label_points(rows)
    print(f"Wrote {len(rows)} label points to {LABEL_POINTS.relative_to(paths.ROOT)}")


if __name__ == "__main__":
    main()
