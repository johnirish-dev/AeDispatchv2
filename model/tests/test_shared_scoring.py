"""tests/fixtures/shared/scoring.json is what the app is checked against; it must still be what this code gives."""

import json

from model import shared_scoring_fixture as fixture


def _same(stored, fresh, at="fixture"):
    if isinstance(stored, float) or isinstance(fresh, float):
        assert abs(stored - fresh) <= 1e-9, at
    elif isinstance(stored, dict):
        assert stored.keys() == fresh.keys(), at
        for key in stored:
            _same(stored[key], fresh[key], f"{at}.{key}")
    elif isinstance(stored, list):
        assert len(stored) == len(fresh), at
        for i, (a, b) in enumerate(zip(stored, fresh)):
            _same(a, b, f"{at}[{i}]")
    else:
        assert stored == fresh, at


def test_the_scoring_fixture_is_current_and_covers_the_cases_it_is_meant_to():
    stored = json.loads(fixture.FILE.read_text(encoding="utf-8"))
    _same(stored, json.loads(json.dumps(fixture.build())))
    together, behind = (v["expected"] for v in stored["variants"])
    assert not together[0]["cluster"] and together[0]["possible_total"] == 4  # puroks one week, only a total the next
    assert not together[1]["cluster"] and together[1]["possible_total"] is None  # three cases split over two puroks
    assert together[2]["cluster"] and together[2]["by_count"]  # no purok in its file: 12 cases cannot fit its 4 puroks at 2 each
    assert together[3]["cluster"] and together[3]["by_count"]  # 4 cases cannot fit its 1 purok
    assert together[0]["on_list"]  # a possible cluster is on the list
    assert any(a["neighbours"] > b["neighbours"] for a, b in zip(together, behind))  # the border neighbours drop out
    assert any(row["on_list"] for row in together) and not all(row["on_list"] for row in together)
