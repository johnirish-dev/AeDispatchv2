"""Builds data/registry/barangay_adjacency.csv and the review list data/registry/adjacency_check.md.

    .venv\\Scripts\\python -m model.build_adjacency

Reads local files only (the registry, each town's boundary file and the optional overrides table).
Each town's tolerance is computed here from its own outlines and written into towns.csv.
The review list is printed as well as saved: a person should check it before anything relies on it.
"""

from __future__ import annotations

import collections
import csv
import json

import numpy as np
from shapely.geometry import shape
from shapely.geometry.base import BaseGeometry

from model import paths
from model.registry import Barangay, load_registry
from model.spatial import (
    NEAR_MISS_FACTOR, TOLERANCE_FACTOR, TOLERANCE_STATUS, Adjacency, build_adjacency, find_pairs, load_boundaries,
    pair_tolerance, project, read_overrides, write_adjacency,
)
from model.towns import Town, load_towns, town_of

SENSITIVITY_TOLERANCES = (0, 25, 50, 100, 150, 250)


def simplification_stats(town: Town) -> dict:
    """How far one town's simplified outlines can be from the true ones: the area of each outline is compared
    with the true area_crs. |area difference| / perimeter is a rough size of how far the whole border moved."""
    data = json.loads(town.boundary_path().read_text(encoding="utf-8"))
    ratios, moves, points = [], [], []
    for f in data["features"]:
        raw = shape(f["geometry"])
        g = project(raw)
        true_area = float(f["properties"]["area_crs"])
        ratios.append(g.area / true_area)
        moves.append(abs(g.area - true_area) / g.length)
        points.append(sum(len(p.exterior.coords) for p in getattr(raw, "geoms", [raw])))
    r, m = np.array(ratios), np.array(moves)
    return {
        "ratio_min": float(r.min()), "ratio_max": float(r.max()), "within_5_percent": float((abs(r - 1) < 0.05).mean()),
        "move_median": float(np.median(m)), "move_p90": float(np.percentile(m, 90)), "move_max": float(m.max()),
        "points_per_polygon": float(np.mean(points)),
    }


def town_tolerance(town: Town) -> float:
    """TOLERANCE_FACTOR times the town's largest border-error estimate, to one decimal of a metre."""
    return round(TOLERANCE_FACTOR * simplification_stats(town)["move_max"], 1)


def record_tolerances(tolerances: dict[str, float], path=paths.TOWNS) -> None:
    """Writes each town's computed tolerance into towns.csv; nothing else in the file changes."""
    with open(path, encoding="utf-8", newline="") as f:
        rows = list(csv.reader(f))
    code, column = rows[0].index("psgc"), rows[0].index("neighbour_tolerance_m")
    for r in rows[1:]:
        if r[code] in tolerances:
            r[column] = f"{tolerances[r[code]]:g}"
    with open(path, "w", encoding="utf-8", newline="") as f:
        csv.writer(f, lineterminator="\n").writerows(rows)


def _names(registry: list[Barangay]) -> dict[str, str]:
    """Names for the review list. With more than one town every name carries its town, since names repeat."""
    several = len({b.town_psgc for b in registry}) > 1
    return {b.psgc: f"{b.name}, {b.town}" if several else b.name for b in registry}


def _marked(name: dict, row: dict, other: str) -> str:
    text = name[other]
    if row["kind"] == "corner":
        return f"{text} (corner only)"
    if row["kind"] == "near":
        return f"{text} ({row['gap_m']:g} m apart)"
    if row["kind"] == "overlap":
        return f"{text} (outlines overlap)"
    if row["kind"] == "added":
        return f"{text} (added by override)"
    return text


def _pair_tables(name: dict, rows: list[dict], near_miss: list, tolerance_m: float) -> list[str]:
    near = [r for r in rows if r["kind"] == "near"]
    corner = [r for r in rows if r["kind"] == "corner"]
    out = [f"**Accepted although the outlines do not touch ({len(near)})**", "", "| Barangay | Barangay | Gap (m) |", "|---|---|---|"]
    out += [f"| {name[r['psgc_a']]} | {name[r['psgc_b']]} | {r['gap_m']:g} |" for r in near]
    out += ["", f"**Left out, between {tolerance_m:g} m and {tolerance_m * NEAR_MISS_FACTOR:g} m apart ({len(near_miss)})**", "",
            "| Barangay | Barangay | Gap (m) |", "|---|---|---|"]
    out += [f"| {name[p.a]} | {name[p.b]} | {p.gap_m:.0f} |" for p in sorted(near_miss, key=lambda p: (p.gap_m, p.a, p.b))]
    out += ["", f"**Touch at a single corner only ({len(corner)})**", "", "| Barangay | Barangay |", "|---|---|"]
    out += [f"| {name[r['psgc_a']]} | {name[r['psgc_b']]} |" for r in corner]
    return out + [""]


def build_report(
    registry: list[Barangay], geometries: dict[str, BaseGeometry], adjacency: Adjacency, overrides: list[dict],
    tolerances: dict[str, float], towns: list[Town],
) -> str:
    name = _names(registry)
    towns = [t for t in towns if any(b.town_psgc == t.psgc for b in registry)]
    rows = adjacency.rows
    within = lambda r, t: town_of(r["psgc_a"]) == t.psgc == town_of(r["psgc_b"])
    cross = [r for r in rows if town_of(r["psgc_a"]) != town_of(r["psgc_b"])]
    all_misses = [
        p for p in find_pairs(geometries, max(tolerances.values()) * NEAR_MISS_FACTOR)
        if pair_tolerance(p, tolerances) < p.gap_m <= pair_tolerance(p, tolerances) * NEAR_MISS_FACTOR
    ]
    components = adjacency.components()
    degrees = [len(adjacency.neighbours(c)) for c in adjacency.codes]

    out = [
        "# Barangay neighbours: please check this list",
        "",
        "Neighbours are worked out from the simplified barangay outlines in each town's boundary file (see `towns.csv`). "
        f"Two barangays are neighbours if their outlines are no further apart than their town's tolerance, which is **{TOLERANCE_FACTOR:g} times the town's largest "
        "border-error estimate** (touching at a single corner counts; a gap under 0.5 m counts as touching). A pair across a town border uses the **larger** of the two. "
        f"The tolerances are **{TOLERANCE_STATUS}** until this list has been checked. To change a single pair, add a line to "
        "`barangay_adjacency_overrides.csv` (action add or remove, with a reason) and rebuild.",
        "",
        "## Summary",
        "",
        f"- Barangays: {len(adjacency.codes)}. Neighbour pairs: {len(rows)}, of which {len(cross)} cross a town border.",
        f"- Neighbours per barangay: {min(degrees)} to {max(degrees)}. Barangays with no neighbour: {len(adjacency.islands())}. "
        f"Connected groups: {len(components)} (sizes {[len(c) for c in components]}).",
        f"- Overrides applied: {len(overrides)}.",
        "",
        "| Town | Barangays | Pairs inside the town | Share an edge | Corner only | Short gap | Overlapping |",
        "|---|---|---|---|---|---|---|",
    ]
    for t in towns:
        mine = [r for r in rows if within(r, t)]
        k = collections.Counter(r["kind"] for r in mine)
        out.append(f"| {t.name} | {sum(b.town_psgc == t.psgc for b in registry)} | {len(mine)} | {k['edge']} | {k['corner']} | {k['near']} | {k['overlap']} |")
    k = collections.Counter(r["kind"] for r in cross)
    out.append(f"| Across borders | | {len(cross)} | {k['edge']} | {k['corner']} | {k['near']} | {k['overlap']} |")

    out += ["", "## Tolerance of each town", "", "| Town | Largest border-error estimate (m) | Tolerance used (m) |", "|---|---|---|"]
    out += [f"| {t.name} | {simplification_stats(t)['move_max']:.1f} | {tolerances[t.psgc]:g} |" for t in towns]
    if len(towns) > 1:
        out.append(f"| Across borders | | {max(tolerances.values()):g} (the larger) |")

    out += ["", "## Why a tolerance is needed", "",
            "The outlines are simplified. For each town, the table compares each simplified area with the true area, and divides the "
            "difference by the perimeter as a rough size of how far a border moved. This is an estimate, not a measurement.", "",
            "| Town | Corner points per outline | Simplified area, share of true | Within 5 percent | Border moved: median / 90th percentile / largest (m) |",
            "|---|---|---|---|---|"]
    for t in towns:
        s = simplification_stats(t)
        out.append(f"| {t.name} | {s['points_per_polygon']:.0f} | {s['ratio_min']:.0%} to {s['ratio_max']:.0%} | {s['within_5_percent']:.0%} | "
                   f"{s['move_median']:.0f} / {s['move_p90']:.0f} / {s['move_max']:.0f} |")

    out += ["", "## How many pairs at other tolerances", "",
            "| Tolerance (m) | " + " | ".join(t.name for t in towns) + " | Across borders |", "|---|" + "---|" * (len(towns) + 1)]
    for tol in SENSITIVITY_TOLERANCES:
        pairs = find_pairs(geometries, tol)
        counts = [sum(town_of(p.a) == t.psgc == town_of(p.b) for p in pairs) for t in towns]
        counts.append(sum(town_of(p.a) != town_of(p.b) for p in pairs))
        out.append(f"| {tol:g} | " + " | ".join(str(c) for c in counts) + " |")

    out += ["", "## Pairs across a town border", "",
            "Each town's outlines were simplified separately, so along a shared border they can overlap or leave a gap. "
            "**Every pair here is flagged: please check these first.**", ""]
    if cross:
        out += ["| Barangay | Barangay | How they meet |", "|---|---|---|"]
        how = {"edge": "share an edge", "corner": "corner only", "near": "gap of {gap_m:g} m", "overlap": "outlines overlap", "added": "added by override"}
        out += [f"| {name[r['psgc_a']]} | {name[r['psgc_b']]} | {how[r['kind']].format(**r)} |" for r in cross]
        misses = [p for p in all_misses if town_of(p.a) != town_of(p.b)]
        widest = max(tolerances.values())
        out += ["", f"Across borders, left out between {widest:g} m and {widest * NEAR_MISS_FACTOR:g} m apart: "
                + ("; ".join(f"{name[p.a]} - {name[p.b]} ({p.gap_m:.0f} m)" for p in sorted(misses, key=lambda p: (p.gap_m, p.a, p.b))) or "none") + "."]
        overlaps = sorted(((p.overlap_m2, p.a, p.b) for p in find_pairs(geometries, 0) if p.kind == "overlap"), reverse=True)
        if overlaps:
            out += ["", f"Largest overlap: {overlaps[0][0]:,.0f} square metres ({name[overlaps[0][1]]} and {name[overlaps[0][2]]})."]
    else:
        out.append("There is only one town, or the towns do not touch.")

    for t in towns:
        out += ["", f"## Pairs to check inside {t.name}", ""]
        out += _pair_tables(name, [r for r in rows if within(r, t)], [p for p in all_misses if town_of(p.a) == t.psgc == town_of(p.b)], tolerances[t.psgc])

    by_pair = {(r["psgc_a"], r["psgc_b"]): r for r in rows}
    for t in towns:
        out += [f"## Neighbours of each barangay in {t.name}", ""]
        for b in sorted((b for b in registry if b.town_psgc == t.psgc), key=lambda b: b.name):
            entries = [_marked(name, by_pair[tuple(sorted((b.psgc, other)))], other) for other in adjacency.neighbours(b.psgc)]
            out.append(f"- **{b.name}** ({len(entries)}): " + "; ".join(sorted(entries)))
        out.append("")
    return "\n".join(out)


def build_all() -> tuple[list[Barangay], dict[str, BaseGeometry], Adjacency, list[dict], str]:
    towns = load_towns()
    registry = load_registry(paths.BARANGAYS, towns)
    geometries = load_boundaries([t.boundary_path() for t in towns], registry)
    overrides = read_overrides(paths.ADJACENCY_OVERRIDES, {b.psgc for b in registry})
    tolerances = {t.psgc: town_tolerance(t) for t in towns}
    adjacency = build_adjacency(geometries, tolerance_m=tolerances, overrides=overrides)
    report = build_report(registry, geometries, adjacency, overrides, tolerances, towns)
    return registry, geometries, adjacency, overrides, report


def main() -> None:
    _, _, adjacency, _, report = build_all()
    record_tolerances({t.psgc: town_tolerance(t) for t in load_towns()})
    write_adjacency(adjacency, paths.ADJACENCY)
    paths.ADJACENCY_REPORT.write_text(report, encoding="utf-8", newline="\n")
    print(report)
    print(f"Wrote {paths.ADJACENCY.relative_to(paths.ROOT)} and {paths.ADJACENCY_REPORT.relative_to(paths.ROOT)}")


if __name__ == "__main__":
    main()
