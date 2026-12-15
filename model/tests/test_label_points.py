import csv
import json

from shapely.geometry import Point, shape

from model import paths
from model.label_points import COLUMNS, LABEL_POINTS, build_label_points
from model.registry import load_registry, pad_psgc
from model.towns import load_towns

TOWNS = load_towns()
REGISTRY = load_registry(paths.BARANGAYS, TOWNS)


def outlines():
    out = {}
    for t in TOWNS:
        with open(t.boundary_path(), encoding="utf-8") as f:
            for feature in json.load(f)["features"]:
                out[pad_psgc(str(feature["properties"]["adm4_psgc"]))] = shape(feature["geometry"])
    return out


def test_every_label_point_lies_inside_its_own_outline():
    shapes = outlines()
    rows = build_label_points(REGISTRY, TOWNS)
    assert len(rows) == len(REGISTRY) == 124
    for r in rows:
        assert shapes[r["psgc"]].covers(Point(float(r["lon"]), float(r["lat"]))), r["name"]


def test_the_file_on_disk_is_what_the_builder_gives_and_records_its_source():
    with open(LABEL_POINTS, encoding="utf-8", newline="") as f:
        on_disk = list(csv.DictReader(f))
    assert list(on_disk[0]) == COLUMNS
    assert on_disk == build_label_points(REGISTRY, TOWNS)
    assert all("representative_point" in r["source"] and "MIT" in r["source"] for r in on_disk)


def test_the_centroid_that_lay_outside_is_now_covered():
    # Bgy. 52 - Matanag: its registry centroid is outside its outline; its label point is inside
    shapes = outlines()
    matanag = next(b for b in REGISTRY if b.name == "Bgy. 52 - Matanag")
    assert not shapes[matanag.psgc].covers(Point(matanag.lon, matanag.lat))
    row = next(r for r in build_label_points(REGISTRY, TOWNS) if r["psgc"] == matanag.psgc)
    assert shapes[matanag.psgc].covers(Point(float(row["lon"]), float(row["lat"])))
