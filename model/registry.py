"""The barangay registry: the 54 barangays of Daraga keyed by 10-digit PSGC code.

Built from three public sources (see README, "Data and licences"):

- centroids:  data/daraga_barangay_centroids.csv (codes stored as 9 digits there)
- area:       the area_crs field (square metres) of
              data/bgysubmuns-municity-500503000.0.01.json
- population: sheet "2020 CPH" of data/2020-census-total-popn-brgy_adm4_new-pcode.xlsx

The build checks that all three agree on the codes and names and stops, listing every
problem, if they do not. The result is data/registry/barangays.csv, which the rest of
the project reads. PSGC codes are text everywhere: a number would lose the leading zero.
"""

from __future__ import annotations

import csv
import json
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from model.xlsx import read_sheet

MUNICIPALITY_PSGC = "0500503000"
EXPECTED_BARANGAYS = 54
# Daraga's 2020 census total, checked by hand against the source; the build stops if the sum differs.
EXPECTED_POPULATION = 133_893

AREA_SOURCE = "faeldon/philippines-json-maps, PSGC 3Q 2026, field area_crs (MIT)"
POPULATION_SOURCE = "PSA 2020 Census of Population and Housing, via OCHA Philippines on HDX (CC BY)"
POPULATION_YEAR = 2020

CENSUS_SHEET = "2020 CPH"
CENSUS_PSGC = "New 10 digit PSGC"
CENSUS_PCODE = "New 10 PCODE"
CENSUS_NAME = "Barangay"
CENSUS_POPULATION = "2020 Census Popn"

COLUMNS = ["psgc", "name", "lat", "lon", "area_km2", "area_source", "population", "population_year", "population_source"]


class RegistryError(ValueError):
    """The sources disagree or the registry file is broken. The message lists every problem."""

    def __init__(self, problems: list[str]):
        self.problems = problems
        super().__init__(f"{len(problems)} problem(s) in the barangay registry:\n  - " + "\n  - ".join(problems))


@dataclass(frozen=True)
class Barangay:
    psgc: str
    name: str
    lat: float
    lon: float
    area_km2: float
    area_source: str
    population: int
    population_year: int
    population_source: str


def pad_psgc(code: str) -> str:
    """A PSGC code as 10-digit text. Codes stored as numbers lose the leading zero: "500503001" -> "0500503001"."""
    code = code.strip()
    if not code.isdigit() or len(code) > 10:
        raise ValueError(f'"{code}" is not a PSGC code')
    return code.zfill(10)


def is_psgc(code: str) -> bool:
    return len(code) == 10 and code.isdigit()


def _clean_name(name: str | None) -> str:
    return unicodedata.normalize("NFC", (name or "").strip())


def _is_whole_number(text: str) -> bool:
    return text.isdigit()


# ---- reading the three sources ---------------------------------------------------------------

def read_centroids(path: str | Path) -> dict[str, dict[str, str]]:
    problems = []
    out: dict[str, dict[str, str]] = {}
    with open(path, encoding="utf-8", newline="") as f:
        for i, r in enumerate(csv.DictReader(f), start=2):
            try:
                psgc = pad_psgc(r["psgc"])
            except ValueError as e:
                problems.append(f"centroids line {i}: {e}")
                continue
            if psgc in out:
                problems.append(f"centroids: {psgc} appears twice")
            out[psgc] = {"name": _clean_name(r["barangay"]), "lat": r["lat"].strip(), "lon": r["lon"].strip()}
    if problems:
        raise RegistryError(problems)
    return out


def read_areas(path: str | Path) -> dict[str, dict[str, object]]:
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    problems = []
    out: dict[str, dict[str, object]] = {}
    for feature in data.get("features", []):
        p = feature.get("properties", {})
        try:
            psgc = pad_psgc(str(p.get("adm4_psgc", "")))
        except ValueError as e:
            problems.append(f"boundaries: {e}")
            continue
        area = p.get("area_crs")
        if psgc in out:
            problems.append(f"boundaries: {psgc} appears twice")
        if not isinstance(area, (int, float)) or isinstance(area, bool) or area <= 0:
            problems.append(f"boundaries: {psgc} has no usable area_crs ({area!r})")
            continue
        out[psgc] = {"name": _clean_name(p.get("adm4_en")), "area_m2": area}
    if problems:
        raise RegistryError(problems)
    return out


def read_census(path: str | Path, municipality_psgc: str = MUNICIPALITY_PSGC) -> dict[str, dict[str, object]]:
    """The census rows of one municipality, keyed by the 10-digit PSGC. Never uses the older Bgy_Code."""
    rows = read_sheet(path, CENSUS_SHEET)
    if rows:
        missing = [c for c in (CENSUS_PSGC, CENSUS_PCODE, CENSUS_NAME, CENSUS_POPULATION) if c not in rows[0]]
        if missing:
            raise RegistryError([f'census: column "{c}" not found' for c in missing])
    prefix = municipality_psgc[:7]
    problems = []
    out: dict[str, dict[str, object]] = {}
    for i, r in enumerate(rows, start=2):
        raw = (r[CENSUS_PSGC] or "").strip()
        pcode = (r[CENSUS_PCODE] or "").strip()
        if not raw.isdigit():
            continue  # not a barangay row (blank or a note)
        psgc = raw.zfill(10)
        if not psgc.startswith(prefix):
            continue
        if not pcode.startswith("PH") or pcode[2:] != psgc:
            problems.append(f'census row {i}: "{CENSUS_PCODE}" {pcode!r} does not match "{CENSUS_PSGC}" {psgc}')
        if psgc in out:
            problems.append(f"census: {psgc} appears twice")
        population = (r[CENSUS_POPULATION] or "").strip()
        if not _is_whole_number(population) or int(population) <= 0:
            problems.append(f"census: {psgc} has no usable population ({population!r})")
            continue
        out[psgc] = {"name": _clean_name(r[CENSUS_NAME]), "population": int(population)}
    if problems:
        raise RegistryError(problems)
    return out


# ---- joining and checking -----------------------------------------------------------------------

def join_sources(
    centroids: dict[str, dict[str, str]],
    areas: dict[str, dict[str, object]],
    census: dict[str, dict[str, object]],
    expected_count: int = EXPECTED_BARANGAYS,
    expected_population: int | None = EXPECTED_POPULATION,
) -> list[Barangay]:
    """Joins the three sources on PSGC. Stops, listing every problem, unless they agree exactly."""
    problems = []
    sources = {"centroids": set(centroids), "boundaries": set(areas), "census": set(census)}
    every = set().union(*sources.values())
    for psgc in sorted(every):
        absent = [name for name, codes in sources.items() if psgc not in codes]
        if absent:
            problems.append(f"{psgc} is missing from: {', '.join(absent)}")
    for name, codes in sources.items():
        if len(codes) != expected_count:
            problems.append(f"{name} has {len(codes)} barangays, expected {expected_count}")

    rows = []
    for psgc in sorted(set(centroids) & set(areas) & set(census)):
        names = {"centroids": centroids[psgc]["name"], "boundaries": areas[psgc]["name"], "census": census[psgc]["name"]}
        if len(set(names.values())) != 1:
            problems.append(f"{psgc}: names differ: " + ", ".join(f"{k}={v!r}" for k, v in names.items()))
            continue
        try:
            lat, lon = float(centroids[psgc]["lat"]), float(centroids[psgc]["lon"])
        except ValueError:
            problems.append(f"{psgc}: centroid is not a number")
            continue
        rows.append(
            Barangay(
                psgc=psgc,
                name=names["census"],
                lat=lat,
                lon=lon,
                area_km2=float(areas[psgc]["area_m2"]) / 1_000_000,
                area_source=AREA_SOURCE,
                population=int(census[psgc]["population"]),
                population_year=POPULATION_YEAR,
                population_source=POPULATION_SOURCE,
            )
        )
    total = sum(b.population for b in rows)
    if not problems and expected_population is not None and total != expected_population:
        problems.append(f"total population is {total:,}, expected {expected_population:,}")
    if problems:
        raise RegistryError(problems)
    return rows


def build_registry(centroids_path: str | Path, boundaries_path: str | Path, census_path: str | Path) -> list[Barangay]:
    return join_sources(read_centroids(centroids_path), read_areas(boundaries_path), read_census(census_path))


# ---- the registry file --------------------------------------------------------------------------

def write_registry(rows: list[Barangay], path: str | Path) -> None:
    with open(path, "w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(COLUMNS)
        for b in rows:
            writer.writerow([
                b.psgc, b.name, f"{b.lat:.5f}", f"{b.lon:.5f}", f"{b.area_km2:.6f}", b.area_source,
                b.population, b.population_year, b.population_source,
            ])


def load_registry(path: str | Path, expected_count: int = EXPECTED_BARANGAYS) -> list[Barangay]:
    """Reads data/registry/barangays.csv, keeping PSGC codes as text, and checks it."""
    problems = []
    rows = []
    with open(path, encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != COLUMNS:
            raise RegistryError([f"expected the columns {','.join(COLUMNS)}, found {reader.fieldnames}"])
        for i, r in enumerate(reader, start=2):
            if not is_psgc(r["psgc"]):
                problems.append(f"line {i}: {r['psgc']!r} is not a 10-digit PSGC code")
                continue
            if not _is_whole_number(r["population"]) or int(r["population"]) <= 0:
                problems.append(f"line {i}: population {r['population']!r} is not a positive whole number")
                continue
            try:
                area = float(r["area_km2"])
                lat, lon = float(r["lat"]), float(r["lon"])
            except ValueError:
                problems.append(f"line {i}: area or centroid is not a number")
                continue
            if area <= 0:
                problems.append(f"line {i}: area must be more than 0")
            if not r["name"].strip():
                problems.append(f"line {i}: name is empty")
            rows.append(Barangay(r["psgc"], r["name"], lat, lon, area, r["area_source"], int(r["population"]), int(r["population_year"]), r["population_source"]))
    codes = [b.psgc for b in rows]
    if len(set(codes)) != len(codes):
        problems.append("a PSGC code appears twice")
    if len(rows) != expected_count and not problems:
        problems.append(f"{len(rows)} barangays, expected {expected_count}")
    if problems:
        raise RegistryError(problems)
    return rows
