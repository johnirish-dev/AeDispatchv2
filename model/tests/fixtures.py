"""Small helpers for the Python tests: the shared fixtures and tiny made-up source files."""

from __future__ import annotations

import csv
import json
from pathlib import Path

from openpyxl import Workbook

from model.paths import ROOT

SHARED = ROOT / "tests" / "fixtures" / "shared"


def shared_rows(name: str) -> list[dict[str, str]]:
    with open(SHARED / name, encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def write_xlsx(path: Path, sheets: dict[str, list[list[str | int | None]]]) -> None:
    """Writes a small .xlsx. Text stays text, numbers stay numbers, None leaves the cell empty."""
    book = Workbook()
    book.remove(book.active)
    for name, rows in sheets.items():
        sheet = book.create_sheet(name)
        for row in rows:
            sheet.append(row)
    book.save(path)


CENSUS_HEADER = ["New 10 digit PSGC", "New 10 PCODE", "Mun_City", "Barangay", "Bgy_Code", "2020 Census Popn"]


def write_sources(folder: Path, barangays: list[tuple[str, str, int, int]], *, census: list[list] | None = None) -> tuple[Path, Path, Path]:
    """Made-up centroids, boundaries and census for (9-digit code, name, area m2, population) rows."""
    centroids = folder / "centroids.csv"
    with open(centroids, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["psgc", "barangay", "level", "lat", "lon"])
        for code, name, _, _ in barangays:
            w.writerow([code, name, "Bgy", "13.1", "123.7"])
    boundaries = folder / "boundaries.json"
    boundaries.write_text(
        json.dumps({"type": "FeatureCollection", "features": [
            {"type": "Feature", "properties": {"adm4_psgc": int(code), "adm4_en": name, "area_crs": area, "area_km2": 1}, "geometry": None}
            for code, name, area, _ in barangays
        ]}),
        encoding="utf-8",
    )
    if census is None:
        census = [[code.zfill(10), "PH" + code.zfill(10), "Daraga", name, "PH" + code, pop] for code, name, _, pop in barangays]
    workbook = folder / "census.xlsx"
    write_xlsx(workbook, {"2020 CPH": [CENSUS_HEADER, *census], "Coding structure": [["x"]]})
    return centroids, boundaries, workbook
