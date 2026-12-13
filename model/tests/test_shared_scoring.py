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
    assert together[0]["cluster"] and not together[1]["cluster"]  # total-only week counted; a split over puroks is not
    assert any(a["neighbours"] > b["neighbours"] for a, b in zip(together, behind))  # the border neighbours drop out
    assert any(row["on_list"] for row in together) and not all(row["on_list"] for row in together)
