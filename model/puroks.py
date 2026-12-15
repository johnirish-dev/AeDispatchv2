"""How many puroks each barangay has: data/registry/barangay_puroks.csv, kept by hand.

A count is optional and is filled only with its source. It lets the cluster rule confirm a cluster
by counting (model/replay.py `cluster_rule`); a barangay without one is left as it was.
"""

from __future__ import annotations

import csv
from pathlib import Path

from model import paths

COLUMNS = ["psgc", "name", "purok_count", "source"]


def purok_key(name: str) -> str:
    """The name a purok is grouped by: letter case and extra spaces do not count. No other variant is guessed."""
    return " ".join(name.split()).lower()


def load_purok_counts(path: str | Path = paths.PUROK_COUNTS) -> dict[str, int]:
    """PSGC -> number of puroks, for the barangays where it is filled."""
    out: dict[str, int] = {}
    seen: set[str] = set()
    problems = []
    with open(path, encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != COLUMNS:
            raise ValueError(f"{Path(path).name}: expected the columns {','.join(COLUMNS)}, found {reader.fieldnames}")
        for line, r in enumerate(reader, start=2):
            psgc, count, source = r["psgc"], r["purok_count"].strip(), r["source"].strip()
            if len(psgc) != 10 or not psgc.isdigit():
                problems.append(f"line {line}: {psgc!r} is not a 10-digit PSGC code")
            elif psgc in seen:
                problems.append(f"line {line}: {psgc} appears twice")
            elif count and (not count.isdigit() or int(count) < 1):
                problems.append(f"line {line}: purok_count must be empty or a positive whole number")
            elif bool(count) != bool(source):
                problems.append(f"line {line}: a purok count needs its source, so give both or neither")
            elif count:
                out[psgc] = int(count)
            seen.add(psgc)
    if problems:
        raise ValueError(f"{len(problems)} problem(s) in {Path(path).name}: " + "; ".join(problems))
    return out
