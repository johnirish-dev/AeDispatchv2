"""Writes tests/fixtures/shared/moran.json: made-up (SYNTHETIC) values on Daraga's real neighbour list and
what model/moran.py, the reference, makes of them with the shared random draws. The app must give the same.

    .venv\\Scripts\\python -m model.shared_moran_fixture
"""

import json

import numpy as np

from model import paths
from model.moran import MAP_PERMUTATIONS, PERMUTATION_SEED, benjamini_hochberg, global_morans_i, local_morans_i, mulberry32
from model.registry import load_registry
from model.spatial import load_adjacency
from model.towns import load_towns

FIXTURE = paths.ROOT / "tests" / "fixtures" / "shared" / "moran.json"
DARAGA = "0500503000"


def town_adjacency():
    registry = load_registry(paths.BARANGAYS, load_towns())
    mine = [b.psgc for b in registry if b.town_psgc == DARAGA]
    return load_adjacency(paths.ADJACENCY, registry).restrict(mine)


def values_for(adjacency) -> dict[str, tuple[int, list[float]]]:
    """Title -> (permutations, values per 1,000 in code order)."""
    n = len(adjacency.codes)
    rand = mulberry32(7)
    background = [round(rand() * 0.8, 3) if rand() < 0.3 else 0.0 for _ in range(n)]
    hot = list(background)
    centre = max(adjacency.codes, key=lambda c: len(adjacency.neighbours(c)))
    for code in [centre, *adjacency.neighbours(centre)]:
        hot[adjacency.codes.index(code)] = 6.0 + len(adjacency.neighbours(code)) / 10
    return {
        "a patch of high neighbours, as the map runs it": (MAP_PERMUTATIONS, hot),
        "a few scattered cases, many equal values": (999, background),
        "one barangay alone": (999, [5.0 if i == 0 else 0.0 for i in range(n)]),
    }


def build() -> dict:
    adjacency = town_adjacency()
    w = adjacency.matrix()
    out = {"town": DARAGA, "data_label": "SYNTHETIC", "seed": PERMUTATION_SEED, "codes": adjacency.codes, "cases": []}
    for title, (permutations, x) in values_for(adjacency).items():
        g = global_morans_i(np.array(x), w, permutations=permutations, rand=mulberry32(PERMUTATION_SEED))
        local = local_morans_i(np.array(x), w, permutations=permutations, rand=mulberry32(PERMUTATION_SEED))
        out["cases"].append({
            "title": title, "permutations": permutations, "x": x,
            "global": {"i": g.i, "expected": g.expected, "permutationMean": g.permutation_mean, "p": g.p_value},
            "local": [
                {"localI": float(r.local_i), "p": float(r.p_value), "q": float(r.q_value), "quadrant": str(r.quadrant)}
                for r in local.itertuples()
            ],
        })
    p = [0.001, 0.008, 0.039, 0.041, 0.042, 0.06, 0.074, 0.205, 0.212, 0.216]
    out["benjamini_hochberg"] = {"p": p, "q": benjamini_hochberg(p)}
    return out


def main() -> None:
    out = build()
    FIXTURE.write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8", newline="\n")
    for case in out["cases"]:
        flagged = sum(r["q"] <= 0.05 for r in case["local"])
        print(case["title"], "-> I", round(case["global"]["i"], 3), "p", case["global"]["p"], "| stand out after correction:", flagged)


if __name__ == "__main__":
    main()
