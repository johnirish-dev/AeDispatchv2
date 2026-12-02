"""Builds data/registry/barangay_adjacency.csv and the review list data/registry/adjacency_check.md.

    .venv\\Scripts\\python -m model.build_adjacency

Reads local files only (the registry, the boundary file and the optional overrides table). The
review list is printed as well as saved: a person should check it before anything relies on it.
"""

from __future__ import annotations

import collections
import math

import numpy as np
from shapely.geometry.base import BaseGeometry

from model import paths
from model.registry import Barangay, load_registry
from model.spatial import (
    ADJACENCY_TOLERANCE_M, NEAR_MISS_FACTOR, TOLERANCE_STATUS, Adjacency, build_adjacency, find_pairs, load_boundaries,
    project, read_overrides, write_adjacency,
)

SENSITIVITY_TOLERANCES = (0, 25, 50, 100, 150, 250)


def simplification_stats(registry: list[Barangay]) -> dict:
    """How far the simplified outlines can be from the true ones: the area in the file is compared with
    the true area_crs. |area difference| / perimeter is a rough size of how far the whole border moved."""
    import json
    from shapely.geometry import shape

    data = json.load(open(paths.BOUNDARIES, encoding="utf-8"))
    ratios, moves = [], []
    for f in data["features"]:
        g = project(shape(f["geometry"]))
        true_area = float(f["properties"]["area_crs"])
        ratios.append(g.area / true_area)
        moves.append(abs(g.area - true_area) / g.length)
    r, m = np.array(ratios), np.array(moves)
    return {
        "ratio_min": float(r.min()), "ratio_max": float(r.max()), "within_5_percent": float((abs(r - 1) < 0.05).mean()),
        "move_median": float(np.median(m)), "move_p90": float(np.percentile(m, 90)), "move_max": float(m.max()),
        "points_per_polygon": float(np.mean([len(shape(f["geometry"]).exterior.coords) for f in data["features"]])),
    }


def label(name: dict, row: dict, other: str) -> str:
    text = name[other]
    if row["kind"] == "corner":
        return f"{text} (corner only)"
    if row["kind"] == "near":
        return f"{text} ({row['gap_m']:g} m apart)"
    if row["kind"] == "added":
        return f"{text} (added by override)"
    return text


def build_report(registry: list[Barangay], geometries: dict[str, BaseGeometry], adjacency: Adjacency, overrides: list[dict], tolerance_m: float) -> str:
    name = {b.psgc: b.name for b in registry}
    rows = adjacency.rows
    kinds = collections.Counter(r["kind"] for r in rows)
    degrees = collections.Counter(len(adjacency.neighbours(c)) for c in adjacency.codes)
    stats = simplification_stats(registry)
    components = adjacency.components()
    overlaps = [
        (geometries[a].intersection(geometries[b]).area, a, b)
        for a, b in ((r["psgc_a"], r["psgc_b"]) for r in rows if r["kind"] in ("edge", "corner"))
    ]
    biggest = max(overlaps) if overlaps else (0.0, "", "")
    near_miss = [p for p in find_pairs(geometries, tolerance_m * NEAR_MISS_FACTOR) if p.gap_m > tolerance_m]

    out = [
        "# Barangay neighbours: please check this list",
        "",
        f"Neighbours are worked out from the simplified barangay outlines in `data/bgysubmuns-municity-500503000.0.01.json`. "
        f"Two barangays are neighbours if their outlines are **at most {tolerance_m:g} m apart** (touching at a single corner counts). "
        f"The tolerance is **{TOLERANCE_STATUS}** until this list has been checked. To change a single pair, add a line to "
        "`barangay_adjacency_overrides.csv` (action add or remove, with a reason) and rebuild.",
        "",
        "## Why a tolerance is needed",
        "",
        f"The outlines have about {stats['points_per_polygon']:.0f} corner points each. Compared with each barangay's true area, "
        f"the simplified area is between {stats['ratio_min']:.0%} and {stats['ratio_max']:.0%} of the truth, and only "
        f"{stats['within_5_percent']:.0%} are within 5 percent. Dividing the area difference by the perimeter gives a rough size of how far "
        f"a border moved: median {stats['move_median']:.0f} m, 90th percentile {stats['move_p90']:.0f} m, largest {stats['move_max']:.0f} m. "
        f"Two neighbouring borders can each move, so a gap of up to about {tolerance_m:g} m can be an artefact of the simplification. "
        "The largest errors are in the crowded town centre (for example Sipi, Kimantong, Maroroy). This is a rough estimate, not a measurement.",
        "",
        "## Summary",
        "",
        f"- Barangays: {len(adjacency.codes)}. Neighbour pairs: {len(rows)} "
        f"({kinds['edge']} share an edge, {kinds['corner']} touch at a corner only, {kinds['near']} are a short gap apart, {kinds['added']} added by override).",
        "- Touching means a gap under 0.5 m: the file's corner points are only good to about that.",
        "- Neighbours per barangay: " + ", ".join(f"{k} neighbours: {v} barangay{'s' if v != 1 else ''}" for k, v in sorted(degrees.items())) + ".",
        f"- Barangays with no neighbour: {len(adjacency.islands())}. Connected groups: {len(components)} (sizes {[len(c) for c in components]}).",
        f"- Overrides applied: {len(overrides)}.",
        f"- Largest overlap between two outlines that touch: {biggest[0]:.0f} square metres"
        + (f" ({name[biggest[1]]} and {name[biggest[2]]})" if biggest[1] else "") + ".",
        "",
        "## How many pairs at other tolerances",
        "",
        "| Tolerance (m) | Neighbour pairs |",
        "|---|---|",
    ]
    for t in SENSITIVITY_TOLERANCES:
        out.append(f"| {t:g}{' (used)' if t == tolerance_m else ''} | {len(find_pairs(geometries, t))} |")
    out += [
        "",
        f"## Pairs to check: accepted although the outlines do not touch ({kinds['near']})",
        "",
        "| Barangay | Barangay | Gap (m) |",
        "|---|---|---|",
    ]
    out += [f"| {name[r['psgc_a']]} | {name[r['psgc_b']]} | {r['gap_m']:g} |" for r in rows if r["kind"] == "near"]
    out += [
        "",
        f"## Pairs to check: left out, between {tolerance_m:g} m and {tolerance_m * NEAR_MISS_FACTOR:g} m apart ({len(near_miss)})",
        "",
        "| Barangay | Barangay | Gap (m) |",
        "|---|---|---|",
    ]
    out += [f"| {name[p.a]} | {name[p.b]} | {p.gap_m:.0f} |" for p in sorted(near_miss, key=lambda p: p.gap_m)]
    out += [
        "",
        f"## Pairs to check: touch at a single corner only ({kinds['corner']})",
        "",
        "| Barangay | Barangay |",
        "|---|---|",
    ]
    out += [f"| {name[r['psgc_a']]} | {name[r['psgc_b']]} |" for r in rows if r["kind"] == "corner"]

    out += ["", "## Neighbours of each barangay", ""]
    by_pair = {(r["psgc_a"], r["psgc_b"]): r for r in rows}
    for b in sorted(registry, key=lambda b: b.name):
        entries = []
        for other in adjacency.neighbours(b.psgc):
            row = by_pair[tuple(sorted((b.psgc, other)))]
            entries.append(label(name, row, other))
        out.append(f"- **{b.name}** ({len(entries)}): " + "; ".join(sorted(entries)))
    out.append("")
    return "\n".join(out)


def main() -> None:
    registry = load_registry(paths.BARANGAYS)
    geometries = load_boundaries(paths.BOUNDARIES, registry)
    overrides = read_overrides(paths.ADJACENCY_OVERRIDES, {b.psgc for b in registry})
    adjacency = build_adjacency(geometries, tolerance_m=ADJACENCY_TOLERANCE_M, overrides=overrides)
    write_adjacency(adjacency, paths.ADJACENCY)
    report = build_report(registry, geometries, adjacency, overrides, ADJACENCY_TOLERANCE_M)
    paths.ADJACENCY_REPORT.write_text(report, encoding="utf-8", newline="\n")
    print(report)
    print(f"Wrote {paths.ADJACENCY.relative_to(paths.ROOT)} and {paths.ADJACENCY_REPORT.relative_to(paths.ROOT)}")


if __name__ == "__main__":
    main()
