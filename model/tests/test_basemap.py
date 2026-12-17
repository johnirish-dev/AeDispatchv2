import hashlib
import json

from model.build_basemap import BASEMAP_DIR, BOX, KINDS, MANIFEST, OUTPUT, SOURCES, build


def test_the_stored_files_are_the_ones_the_manifest_describes():
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    assert [e["file"] for e in manifest["entries"]] == [f"raw/{s['file']}" for s in SOURCES]
    for entry in manifest["entries"]:
        raw = (BASEMAP_DIR / entry["file"]).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == entry["sha256"] and len(raw) == entry["bytes"]
    assert hashlib.sha256(OUTPUT.read_bytes()).hexdigest() == manifest["output"]["sha256"]
    assert manifest["attribution"] == "© OpenStreetMap contributors"
    assert "Open Database Licence" in manifest["licence"]


def test_the_basemap_is_rebuilt_exactly_from_the_raw_files_alone():
    basemap, manifest = build()
    text = json.dumps(basemap, separators=(",", ":"), ensure_ascii=False) + "\n"
    assert text.encode("utf-8") == OUTPUT.read_bytes()
    assert json.loads(MANIFEST.read_text(encoding="utf-8")) == manifest


def test_every_line_is_a_known_kind_touching_the_box_with_at_least_two_points():
    south, west, north, east = BOX
    lines = json.loads(OUTPUT.read_text(encoding="utf-8"))["lines"]
    assert {line["kind"] for line in lines} == set(KINDS)
    for line in lines:
        assert len(line["points"]) >= 2
        # Overpass returns a whole way that crosses the box, so its ends may lie outside; the server cuts them (basemap.ts)
        assert any(west <= lon <= east and south <= lat <= north for lon, lat in line["points"])


def test_the_queries_ask_only_for_a_box_of_the_two_towns():
    for source in SOURCES:
        assert str(BOX[0]) in source["query"] and "name" not in source["query"]
