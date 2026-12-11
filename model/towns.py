"""The towns (cities and municipalities) the project knows: data/registry/towns.csv.

Nothing else may assume a particular town. Adding one means adding a row here, its boundary
file in data/, and rebuilding. Case data may arrive for any of them, or for none.

A barangay's town follows from its PSGC code: the first seven digits, then "000".
"""

from __future__ import annotations

import csv
import hashlib
from dataclasses import dataclass
from pathlib import Path

from model import paths
from model.names import name_key

COLUMNS = ["psgc", "name", "other_names", "expected_barangays", "expected_population", "expected_source",
           "boundary_file", "boundary_sha256", "team_visits_per_week_max",
           "team_visits_status", "neighbour_tolerance_m"]


class TownError(ValueError):
    """The town list is broken, or a town is unknown."""


@dataclass(frozen=True)
class Town:
    psgc: str
    name: str
    other_names: tuple[str, ...]
    expected_barangays: int
    expected_population: int
    expected_source: str
    boundary_file: str
    boundary_sha256: str
    team_visits_per_week_max: int | None  # most barangays the health office team can visit in a week (Tier 2); a ceiling
    neighbour_tolerance_m: float | None = None  # computed by model.build_adjacency from the town's outlines
    team_visits_status: str = ""  # how far the ceiling can be trusted; empty only where there is none

    def boundary_path(self, data_dir: Path = paths.DATA) -> Path:
        path = data_dir / self.boundary_file
        if not path.exists():
            raise TownError(f"{self.name}: the boundary file {self.boundary_file} is not in {data_dir}")
        if self.boundary_sha256 and hashlib.sha256(path.read_bytes()).hexdigest() != self.boundary_sha256:
            raise TownError(f"{self.name}: {self.boundary_file} does not match the SHA-256 in towns.csv")
        return path


def town_of(barangay_psgc: str) -> str:
    """The PSGC code of the town a barangay belongs to."""
    return barangay_psgc[:7] + "000"


def load_towns(path: str | Path = paths.TOWNS) -> list[Town]:
    problems = []
    towns = []
    with open(path, encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != COLUMNS:
            raise TownError(f"{path}: expected the columns {','.join(COLUMNS)}, found {reader.fieldnames}")
        for line, r in enumerate(reader, start=2):
            code = r["psgc"]
            if len(code) != 10 or not code.isdigit() or not code.endswith("000"):
                problems.append(f"line {line}: {code!r} is not a 10-digit town PSGC code")
                continue
            if not (r["expected_barangays"].isdigit() and r["expected_population"].isdigit()):
                problems.append(f"line {line}: expected counts must be whole numbers")
                continue
            ceiling, status = r["team_visits_per_week_max"].strip(), r["team_visits_status"].strip()
            if ceiling and (not ceiling.isdigit() or int(ceiling) < 1):
                problems.append(f"line {line}: team_visits_per_week_max must be empty or a positive whole number")
                continue
            if bool(ceiling) != bool(status):
                problems.append(f"line {line}: team_visits_status says how far the ceiling can be trusted, so give both or neither")
                continue
            try:
                tolerance = float(r["neighbour_tolerance_m"]) if r["neighbour_tolerance_m"].strip() else None
            except ValueError:
                problems.append(f"line {line}: neighbour_tolerance_m must be empty or a number")
                continue
            towns.append(Town(
                code, r["name"], tuple(n.strip() for n in r["other_names"].split(";") if n.strip()),
                int(r["expected_barangays"]), int(r["expected_population"]), r["expected_source"],
                r["boundary_file"], r["boundary_sha256"], int(ceiling) if ceiling else None, tolerance, status,
            ))
    codes = [t.psgc for t in towns]
    if len(set(codes)) != len(codes):
        problems.append("a town code appears twice")
    keys = [name_key(n) for t in towns for n in (t.name, *t.other_names)]
    if len(set(keys)) != len(keys):
        problems.append("two towns (or two names of a town) are written the same way")
    if not towns and not problems:
        problems.append("no towns listed")
    if problems:
        raise TownError(f"{Path(path).name}: " + "; ".join(problems))
    return sorted(towns, key=lambda t: t.psgc)


def match_town(name: str, towns: list[Town]) -> str:
    """The town code for a town name (or its PSGC code). An unknown town is an error, never a guess."""
    text = name.strip()
    for t in towns:
        if text == t.psgc or (name_key(text) and name_key(text) in {name_key(n) for n in (t.name, *t.other_names)}):
            return t.psgc
    raise TownError(f'"{name}" is not a town in towns.csv ({", ".join(t.name for t in towns)})')
