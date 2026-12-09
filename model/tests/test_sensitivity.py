"""The saved-prediction key, and the comparison of variants."""

import numpy as np
import pandas as pd
import pytest

from model import paths, sensitivity
from model.evaluate import cache_key
from model.registry import load_registry
from model.splits import SplitSettings
from model.tests.model_fixtures import D, REGISTRY, START, TOWNS, case_counts, dataset, load_town
from model.towns import load_towns

CODE = {"splits.py": "a", "train.py": "b"}


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    return dataset(load_town(tmp_path_factory.mktemp("key"), D, case_counts(D, START, 100, 1), delay=2, name="d.csv"))


def key(rows, features, **kw):
    return cache_key(rows, features, kw.get("split", SplitSettings()), kw.get("boosting", False), kw.get("code", CODE))


def test_the_key_follows_what_a_fit_sees(built):
    rows, features = built.rows, built.features
    first = key(rows, features)
    assert key(rows.copy(), features) == first
    assert key(rows.assign(unused=1), features) == first  # a column no fit reads
    changed = rows.copy()
    changed.loc[5, "neighbour_rate_4w"] += 0.1  # another neighbour list, delay or feature rule
    relabelled = rows.copy()
    relabelled.loc[5, "y"] = 1 - np.nan_to_num(relabelled.loc[5, "y"])
    for other in (
        key(changed, features), key(relabelled, features), key(rows.iloc[:-1], features), key(rows, features[:3]),
        key(rows, features, split=SplitSettings(refit_weeks=8)), key(rows, features, boosting=True),
        key(rows, features, code={**CODE, "train.py": "edited"}),
    ):
        assert other != first


def test_metric_and_report_code_are_not_in_the_key():
    from model.evaluate import FIT_CODE

    assert FIT_CODE == ["splits.py", "train.py"]


def frame(weeks, y, model):
    return pd.DataFrame({"psgc": "a", "origin": weeks, "y": y, "model": model})


def test_variants_are_compared_on_the_rows_they_share():
    frames = {"d": frame([1, 2, 3], [0, 1, 0], [0.1, 0.2, 0.3]), "v": frame([2, 3, 4], [1, 1, 0], [0.4, 0.5, 0.6])}
    shared = sensitivity.common_rows(frames)
    assert sensitivity.restrict(frames["d"], shared).origin.tolist() == [2, 3]
    facts = {f["variant"]: f for f in sensitivity.variant_facts(frames, "d", shared)}
    assert facts["d"]["rows_not_shared"] == 1 and facts["v"]["labels_differing_from_default"] == 1
    assert facts["v"]["positives_on_shared_rows"] == 2


def test_verdicts_and_changed_conclusions():
    assert [sensitivity.verdict(0.1, 0.2), sensitivity.verdict(-0.2, -0.1), sensitivity.verdict(-0.1, 0.1)] == ["better", "worse", "no difference"]
    table = pd.DataFrame([
        {"variant": v, "rows": "all rows", "scope": "T", "metric": "pr_auc", "k": "", "method": "model", "against": "random", "low": low, "high": low + 0.1}
        for v, low in (("d", 0.2), ("v", -0.05))
    ])
    facts = {v: {("all rows", "T"): {"ks": {3: "capacity", 4: "also reported"}}} for v in ("d", "v")}
    found = sensitivity.conclusions(table, facts, ["d", "v"], "d")
    line = found[(found.metric == "pr_auc") & (found.against == "random")].iloc[0]
    assert (line.d, line.v, line.changed) == ("better", "no difference", "v")


def test_the_neighbour_variants_are_built_in_memory():
    towns = load_towns()
    registry = load_registry(paths.BARANGAYS, towns)
    before = paths.ADJACENCY.read_bytes(), paths.TOWNS.read_bytes()
    lists, body = sensitivity.neighbour_variants(towns, registry)
    assert list(lists) == ["default", "50 m", "150 m"]
    pairs = {name: len(a.rows) for name, a in lists.items()}
    assert pairs["50 m"] < pairs["150 m"] and pairs["default"] == 349
    assert (paths.ADJACENCY.read_bytes(), paths.TOWNS.read_bytes()) == before


def test_a_small_family_runs_end_to_end():
    rng = np.random.default_rng(2)
    rows = pd.DataFrame([(b.psgc, b.town_psgc, START + w) for w in range(30) for b in REGISTRY], columns=["psgc", "town_psgc", "origin"])
    rows["y"] = (rng.random(len(rows)) < 0.15).astype(float)
    rows["label_rule"] = "usual_high"
    for m in sensitivity.DELAY_METHODS:
        rows[m] = rng.random(len(rows))
    other = rows.copy()
    other["model"] = rng.random(len(rows))
    labels = rows[["psgc", "town_psgc", "origin", "y", "label_rule"]]
    frames = {"default": rows, "v": other.iloc[5:]}
    table, facts, rows_facts = sensitivity.run_family(frames, {"default": labels, "v": labels}, "default", TOWNS, sensitivity.DELAY_METHODS, "f", draws=2, resamples=50)
    assert len(table[(table.variant == "v") & (table.against == "default_model")])
    text = "\n".join(sensitivity.family_report("Family", table, facts, rows_facts, "default", "SYNTHETIC"))
    assert "[SYNTHETIC]" in text and "model minus default model" in text and "Conclusions that change" in text
