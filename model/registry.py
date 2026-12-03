"""The barangay registry: every barangay of every town in data/registry/towns.csv, keyed by 10-digit PSGC.

For each town it is built from two public sources (see README, "Data and licences"):

- the town's boundary file: area from its area_crs field (square metres) and the centroid of the outline,
- population: sheet "2020 CPH" of data/2020-census-total-popn-brgy_adm4_new-pcode.xlsx.

The build checks that both agree on the codes and names, and that each town has the number of
barangays and the population given in towns.csv (the population from PSA's published figures). It stops, listing
every problem, if not. The result is data/registry/barangays.csv, which the rest of the project
reads. PSGC codes are text everywhere: a number would lose the leading zero.
"""

from __future__ import annotations

import csv
import json
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from shapely.geometry import shape

from model import paths
from model.towns import Town, load_towns, town_of
from model.xlsx import read_sheet

AREA_SOURCE = "faeldon/philippines-json-maps, PSGC 3Q 2026, field area_crs (MIT)"
POPULATION_SOURCE = "PSA 2020 Census of Population and Housing, via OCHA Philippines on HDX (CC BY)"
POPULATION_YEAR = 2020

CENSUS_SHEET = "2020 CPH"
CENSUS_PSGC = "New 10 digit PSGC"
CENSUS_PCODE = "New 10 PCODE"
CENSUS_NAME = "Barangay"
CENSUS_POPULATION = "2020 Census Popn"

COLUMNS = ["psgc", "name", "lat", "lon", "area_km2", "area_source", "population", "population_year", "population_source", "town_psgc", "town"]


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
    town_psgc: str = ""
    town: str = ""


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
        if feature.get("geometry"):
            centre = shape(feature["geometry"]).centroid
            out[psgc].update(lat=f"{centre.y:.5f}", lon=f"{centre.x:.5f}")
    if problems:
        raise RegistryError(problems)
    return out


def read_census(path: str | Path, municipality_psgc: str) -> dict[str, dict[str, object]]:
    """The census rows of one municipality, keyed by the 10-digit PSGC. Never uses the older Bgy_Code."""
    return census_of_town(read_sheet(path, CENSUS_SHEET), municipality_psgc)


def census_of_town(rows: list[dict], municipality_psgc: str) -> dict[str, dict[str, object]]:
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
    *,
    expected_count: int,
    expected_population: int | None,
    town_psgc: str = "",
    town: str = "",
) -> list[Barangay]:
    """Joins one town's sources on PSGC. Stops, listing every problem, unless they agree exactly."""
    label = f"{town}: " if town else ""
    problems = []
    sources = {"centroids": set(centroids), "boundaries": set(areas), "census": set(census)}
    every = set().union(*sources.values())
    for psgc in sorted(every):
        absent = [name for name, codes in sources.items() if psgc not in codes]
        if absent:
            problems.append(f"{label}{psgc} is missing from: {', '.join(absent)}")
        if town_psgc and town_of(psgc) != town_psgc:
            problems.append(f"{label}{psgc} does not belong to town {town_psgc}")
    for name, codes in sources.items():
        if len(codes) != expected_count:
            problems.append(f"{label}{name} has {len(codes)} barangays, expected {expected_count}")

    rows = []
    for psgc in sorted(set(centroids) & set(areas) & set(census)):
        names = {"centroids": centroids[psgc]["name"], "boundaries": areas[psgc]["name"], "census": census[psgc]["name"]}
        if len(set(names.values())) != 1:
            problems.append(f"{label}{psgc}: names differ: " + ", ".join(f"{k}={v!r}" for k, v in names.items()))
            continue
        try:
            lat, lon = float(centroids[psgc]["lat"]), float(centroids[psgc]["lon"])
        except ValueError:
            problems.append(f"{label}{psgc}: centroid is not a number")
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
                town_psgc=town_psgc or town_of(psgc),
                town=town,
            )
        )
    total = sum(b.population for b in rows)
    if not problems and expected_population is not None and total != expected_population:
        problems.append(f"{label}total population is {total:,}, expected {expected_population:,}")
    if problems:
        raise RegistryError(problems)
    return rows


def build_registry(census_path: str | Path, towns: list[Town] | None = None, data_dir: Path = paths.DATA) -> list[Barangay]:
    """Every barangay of every listed town, checked town by town. Problems from all towns are reported together."""
    towns = load_towns() if towns is None else towns
    sheet = read_sheet(census_path, CENSUS_SHEET)  # one read: the workbook covers the whole country
    rows: list[Barangay] = []
    problems: list[str] = []
    for t in towns:
        try:
            areas = read_areas(t.boundary_path(data_dir))
            centroids = {k: v for k, v in areas.items() if "lat" in v}
            rows += join_sources(
                centroids, areas, census_of_town(sheet, t.psgc), expected_count=t.expected_barangays,
                expected_population=t.expected_population, town_psgc=t.psgc, town=t.name,
            )
        except RegistryError as e:
            problems += [p if p.startswith(t.name) else f"{t.name}: {p}" for p in e.problems]
    if problems:
        raise RegistryError(problems)
    return sorted(rows, key=lambda b: b.psgc)


# ---- the registry file --------------------------------------------------------------------------

def write_registry(rows: list[Barangay], path: str | Path) -> None:
    with open(path, "w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(COLUMNS)
        for b in rows:
            writer.writerow([
                b.psgc, b.name, f"{b.lat:.5f}", f"{b.lon:.5f}", f"{b.area_km2:.6f}", b.area_source,
                b.population, b.population_year, b.population_source, b.town_psgc, b.town,
            ])


def load_registry(path: str | Path, towns: list[Town] | None = None) -> list[Barangay]:
    """Reads data/registry/barangays.csv, keeping PSGC codes as text, and checks it against the town list:
    every barangay belongs to a listed town, and each town has its expected number and population."""
    towns = load_towns() if towns is None else towns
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
            if r["town_psgc"] != town_of(r["psgc"]):
                problems.append(f"line {i}: town code {r['town_psgc']!r} does not match the barangay code {r['psgc']}")
            rows.append(Barangay(r["psgc"], r["name"], lat, lon, area, r["area_source"], int(r["population"]), int(r["population_year"]), r["population_source"], r["town_psgc"], r["town"]))
    codes = [b.psgc for b in rows]
    if len(set(codes)) != len(codes):
        problems.append("a PSGC code appears twice")
    if not problems:
        listed = {t.psgc: t for t in towns}
        for code in sorted({b.town_psgc for b in rows} - set(listed)):
            problems.append(f"town {code} is not in towns.csv")
        for t in towns:
            mine = [b for b in rows if b.town_psgc == t.psgc]
            if len(mine) != t.expected_barangays:
                problems.append(f"{t.name}: {len(mine)} barangays, expected {t.expected_barangays}")
            elif sum(b.population for b in mine) != t.expected_population:
                problems.append(f"{t.name}: total population {sum(b.population for b in mine):,}, expected {t.expected_population:,}")
    if problems:
        raise RegistryError(problems)
    return rows
