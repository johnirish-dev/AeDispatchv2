"""Which barangays are neighbours, and the helpers that build neighbour features.

Neighbours come from the boundary files of the towns in data/registry/towns.csv, all together, so
barangays on either side of a town border can be neighbours. The files are simplified (about 7 corner points per barangay), so a strict "touches" test can
miss real neighbours: the simplified polygons can differ a lot from the true areas in crowded
centres. Two barangays are therefore neighbours if the gap between their simplified outlines is at
most the town's tolerance: TOLERANCE_FACTOR times the town's largest border-error estimate (see
model/build_adjacency.py), and for a pair across a town border the larger of the two towns'
tolerances (queen contiguity: touching at a
single corner counts too). The tolerance is PROVISIONAL until the printed neighbour list has been
checked by a person. A small override table can add or remove single pairs, each with a reason.

Distances are measured in metres after projecting longitude and latitude with a simple local
rule (good to a fraction of a percent across Albay's few dozen kilometres), so no mapping package is needed.
Each town's outlines were simplified separately, so along a town border they can overlap or leave
small gaps; overlapping pairs are marked "overlap".

Nothing here knows about cases or weeks. Neighbour features for the model are built from these
helpers in Stage 6, where the leakage guard (what is known at the time) is applied.
"""

from __future__ import annotations

import csv
import json
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from shapely.affinity import scale
from shapely.geometry import shape
from shapely.geometry.base import BaseGeometry

from model.registry import Barangay, is_psgc
from model.names import name_key
from model.towns import town_of

CENTRE_LAT = 13.13  # for the local projection; changing it would shift every measured gap
METRES_PER_DEGREE_LAT = 110_574.0  # near 13 N
METRES_PER_DEGREE_LON = 111_320.0 * math.cos(math.radians(CENTRE_LAT))
TOLERANCE_FACTOR = 2.0  # tolerance = this times a town's largest border-error estimate
TOLERANCE_STATUS = "PROVISIONAL"
NEAR_MISS_FACTOR = 3.0  # pairs up to this many times the tolerance are listed as near misses for review
TOUCH_M = 0.5  # a gap below this counts as touching: the file's corner points are only good to about this, so a gap of centimetres is noise
EDGE_MIN_M = 2.0  # sharing at least this much outline means a shared edge, not just a corner
OVERLAP_MIN_M2 = 100.0  # two outlines covering this much of the same ground are marked as overlapping

ADJACENCY_COLUMNS = ["psgc_a", "psgc_b", "gap_m", "shared_edge_m", "kind", "basis"]
OVERRIDE_COLUMNS = ["psgc_a", "psgc_b", "action", "reason"]


class SpatialError(ValueError):
    """The boundaries, the neighbour table or an override is not usable."""


@dataclass(frozen=True)
class Pair:
    a: str  # PSGC, a < b
    b: str
    gap_m: float
    shared_edge_m: float
    overlap_m2: float = 0.0

    @property
    def kind(self) -> str:
        if self.gap_m >= TOUCH_M:
            return "near"  # not touching: the outlines are a short gap apart
        if self.overlap_m2 > OVERLAP_MIN_M2:
            return "overlap"
        return "edge" if self.shared_edge_m >= EDGE_MIN_M else "corner"


# ---- boundaries ------------------------------------------------------------------------------------

def project(geometry: BaseGeometry) -> BaseGeometry:
    """Longitude and latitude to metres (a local scale), keeping the shape."""
    return scale(geometry, xfact=METRES_PER_DEGREE_LON, yfact=METRES_PER_DEGREE_LAT, origin=(0, 0))


def load_boundaries(files: str | Path | list[Path], registry: list[Barangay]) -> dict[str, BaseGeometry]:
    """The barangay outlines in metres, keyed by 10-digit PSGC, from one boundary file or several (one per
    town). Stops, listing every problem, if they do not match the registry (codes and names) or an outline
    is empty or invalid."""
    files = [files] if isinstance(files, (str, Path)) else list(files)
    features = []
    for path in files:
        with open(path, encoding="utf-8") as f:
            features += json.load(f).get("features", [])
    names = {b.psgc: b.name for b in registry}
    problems = []
    out: dict[str, BaseGeometry] = {}
    for feature in features:
        props = feature.get("properties", {})
        raw = str(props.get("adm4_psgc", "")).strip()
        psgc = raw.zfill(10) if raw.isdigit() else raw
        if not is_psgc(psgc):
            problems.append(f"boundary feature with code {raw!r} is not a PSGC code")
            continue
        if psgc in out:
            problems.append(f"{psgc} appears twice in the boundary files")
            continue
        if psgc not in names:
            problems.append(f"{psgc} is in a boundary file but not in the registry")
            continue
        if name_key(str(props.get("adm4_en", ""))) != name_key(names[psgc]):
            problems.append(f"{psgc}: boundary name {props.get('adm4_en')!r} differs from the registry name {names[psgc]!r}")
        geometry = shape(feature["geometry"])
        if geometry.is_empty or not geometry.is_valid or geometry.geom_type not in ("Polygon", "MultiPolygon"):
            problems.append(f"{psgc} ({names[psgc]}): the outline is empty or not valid")
            continue
        out[psgc] = project(geometry)
    for psgc in sorted(set(names) - set(out)):
        problems.append(f"{psgc} ({names[psgc]}) has no outline in the boundary files")
    if problems:
        raise SpatialError("The boundary files do not match the registry:\n  - " + "\n  - ".join(problems))
    return out


def _shared_edge_m(a: BaseGeometry, b: BaseGeometry) -> float:
    """How much of b's outline lies within TOUCH_M of a's outline: the length of the shared edge (0 for a single corner)."""
    return float(a.boundary.buffer(TOUCH_M).intersection(b.boundary).length)


def find_pairs(geometries: dict[str, BaseGeometry], max_gap_m: float) -> list[Pair]:
    """Every pair of barangays whose outlines are at most `max_gap_m` apart, sorted by code. Outlines that
    touch (a gap under TOUCH_M) are always included, even when `max_gap_m` is 0."""
    codes = sorted(geometries)
    pairs = []
    for i, a in enumerate(codes):
        for b in codes[i + 1 :]:
            gap = geometries[a].distance(geometries[b])
            if gap < TOUCH_M or gap <= max_gap_m:
                shared = _shared_edge_m(geometries[a], geometries[b]) if gap < TOUCH_M else 0.0
                overlap = geometries[a].intersection(geometries[b]).area if gap < TOUCH_M else 0.0
                pairs.append(Pair(a, b, 0.0 if gap < TOUCH_M else float(gap), float(shared), float(overlap)))
    return pairs


# ---- the neighbour table -------------------------------------------------------------------------------

class Adjacency:
    """Who neighbours whom. Symmetric, no barangay is its own neighbour."""

    def __init__(self, codes: list[str], rows: list[dict]):
        self.codes = sorted(codes)
        self.rows = sorted(rows, key=lambda r: (r["psgc_a"], r["psgc_b"]))
        known = set(self.codes)
        seen = set()
        for r in self.rows:
            a, b = r["psgc_a"], r["psgc_b"]
            if a not in known or b not in known:
                raise SpatialError(f"the neighbour pair {a} - {b} names a barangay that is not in the registry")
            if not a < b:
                raise SpatialError(f"the neighbour pair {a} - {b} must be written with the smaller code first")
            if (a, b) in seen:
                raise SpatialError(f"the neighbour pair {a} - {b} appears twice")
            seen.add((a, b))
        self._index = {c: i for i, c in enumerate(self.codes)}
        self._neighbours: dict[str, set[str]] = {c: set() for c in self.codes}
        for a, b in seen:
            self._neighbours[a].add(b)
            self._neighbours[b].add(a)

    def neighbours(self, psgc: str) -> list[str]:
        return sorted(self._neighbours[psgc])

    def matrix(self) -> np.ndarray:
        """The 0/1 matrix in code order (rows and columns follow `codes`)."""
        n = len(self.codes)
        w = np.zeros((n, n))
        for r in self.rows:
            i, j = self._index[r["psgc_a"]], self._index[r["psgc_b"]]
            w[i, j] = w[j, i] = 1.0
        return w

    def restrict(self, codes: list[str]) -> "Adjacency":
        """Only these barangays (for example one town); pairs that reach outside them are dropped."""
        keep = set(codes)
        return Adjacency(list(keep), [r for r in self.rows if r["psgc_a"] in keep and r["psgc_b"] in keep])

    def islands(self) -> list[str]:
        return [c for c in self.codes if not self._neighbours[c]]

    def components(self) -> list[list[str]]:
        seen: set[str] = set()
        out = []
        for c in self.codes:
            if c in seen:
                continue
            stack, group = [c], set()
            while stack:
                x = stack.pop()
                if x not in group:
                    group.add(x)
                    stack.extend(self._neighbours[x] - group)
            seen |= group
            out.append(sorted(group))
        return out


def read_overrides(path: str | Path, codes: set[str]) -> list[dict]:
    """Manual changes to single pairs. Each needs an action (add or remove) and a reason."""
    path = Path(path)
    if not path.exists():
        return []
    problems = []
    rows = []
    with open(path, encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != OVERRIDE_COLUMNS:
            raise SpatialError(f"{path.name}: expected the columns {','.join(OVERRIDE_COLUMNS)}, found {reader.fieldnames}")
        for line, r in enumerate(reader, start=2):
            a, b = sorted((r["psgc_a"].strip(), r["psgc_b"].strip()))
            if a not in codes or b not in codes or a == b:
                problems.append(f"line {line}: {r['psgc_a']} - {r['psgc_b']} is not a pair of different barangays in the registry")
            if r["action"] not in ("add", "remove"):
                problems.append(f"line {line}: action must be add or remove, not {r['action']!r}")
            if not r["reason"].strip():
                problems.append(f"line {line}: a reason is required")
            rows.append({"psgc_a": a, "psgc_b": b, "action": r["action"], "reason": r["reason"].strip()})
    if problems:
        raise SpatialError(f"{path.name}:\n  - " + "\n  - ".join(problems))
    return rows


def pair_tolerance(pair: Pair, tolerance_m: float | dict[str, float]) -> float:
    """The tolerance that applies to a pair: its town's, or the larger of the two across a border."""
    if not isinstance(tolerance_m, dict):
        return tolerance_m
    try:
        return max(tolerance_m[town_of(pair.a)], tolerance_m[town_of(pair.b)])
    except KeyError as e:
        raise SpatialError(f"no neighbour tolerance for town {e.args[0]}") from None


def build_adjacency(
    geometries: dict[str, BaseGeometry],
    *,
    tolerance_m: float | dict[str, float],
    overrides: list[dict] | None = None,
) -> Adjacency:
    """Neighbours from the outlines, then the manual overrides. `tolerance_m` is one number, or one per town
    (town PSGC -> metres); a pair across a town border uses the larger of the two and is flagged for review."""
    rows = {}
    for p in find_pairs(geometries, max(tolerance_m.values()) if isinstance(tolerance_m, dict) else tolerance_m):
        limit = pair_tolerance(p, tolerance_m)
        if p.gap_m >= TOUCH_M and p.gap_m > limit:
            continue
        basis = f"boundary file, gap at most {limit:g} m"
        if town_of(p.a) != town_of(p.b):
            basis = f"across a town border, please check; gap at most {limit:g} m"
        rows[(p.a, p.b)] = {
            "psgc_a": p.a, "psgc_b": p.b, "gap_m": round(p.gap_m, 1), "shared_edge_m": round(p.shared_edge_m, 1),
            "kind": p.kind, "basis": basis,
        }
    problems = []
    for o in overrides or []:
        key = (o["psgc_a"], o["psgc_b"])
        if o["action"] == "add":
            if key in rows:
                problems.append(f"override adds {key[0]} - {key[1]}, which is already a neighbour pair")
            else:
                rows[key] = {"psgc_a": key[0], "psgc_b": key[1], "gap_m": "", "shared_edge_m": "", "kind": "added", "basis": f"override: {o['reason']}"}
        else:
            if key not in rows:
                problems.append(f"override removes {key[0]} - {key[1]}, which is not a neighbour pair")
            else:
                del rows[key]
    if problems:
        raise SpatialError("The overrides do not fit the neighbour table:\n  - " + "\n  - ".join(problems))
    return Adjacency(list(geometries), list(rows.values()))


def write_adjacency(adjacency: Adjacency, path: str | Path) -> None:
    with open(path, "w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=ADJACENCY_COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(adjacency.rows)


def load_adjacency(path: str | Path, registry: list[Barangay]) -> Adjacency:
    with open(path, encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != ADJACENCY_COLUMNS:
            raise SpatialError(f"{path}: expected the columns {','.join(ADJACENCY_COLUMNS)}, found {reader.fieldnames}")
        rows = [dict(r) for r in reader]
    return Adjacency([b.psgc for b in registry], rows)


# ---- neighbour features ---------------------------------------------------------------------------------

def row_standardised(w: np.ndarray) -> np.ndarray:
    """Each row divided by its neighbour count, so a row of the result averages the neighbours.
    A barangay with no neighbours cannot be averaged, so that is an error."""
    sums = w.sum(axis=1)
    if (sums == 0).any():
        raise SpatialError(f"{int((sums == 0).sum())} barangay(s) have no neighbours, so their neighbours cannot be averaged")
    return w / sums[:, None]


def neighbour_sum(values: np.ndarray, w: np.ndarray) -> np.ndarray:
    """For each barangay, the sum of its neighbours' values. `values` is one number per barangay
    (in `Adjacency.codes` order) or a table with one row per barangay and one column per week."""
    return w @ np.asarray(values, dtype=float)


def neighbour_mean(values: np.ndarray, w: np.ndarray) -> np.ndarray:
    """For each barangay, the average of its neighbours' values (the spatial lag)."""
    return row_standardised(w) @ np.asarray(values, dtype=float)
