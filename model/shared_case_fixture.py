"""Writes tests/fixtures/shared/case_load.json: small made-up case files (SYNTHETIC counts, real barangay
names) and what model/cases.py, the reference, makes of them. The app's case reader must give the same.

    .venv\\Scripts\\python -m model.shared_case_fixture
"""

import json
import tempfile
from pathlib import Path

from model import paths
from model.cases import CaseDataError, load_weekly_counts
from model.names import TownNames, load_aliases
from model.registry import load_registry
from model.towns import load_towns
from model.week_calendar import WeekCalendar

CASES = {
    "a missing row means 0, puroks add up, aliases and accents match": ("sparse", "week,barangay,purok,cases,data_label\n"
        "2026-W45,Dist. 1,,2,SYNTHETIC\n"
        "2026-W45,ALCALA,Purok 1,3,SYNTHETIC\n"
        "2026-W45,Alcala,Purok  2,1,SYNTHETIC\n"
        "2026-W45,Bañadero,,0,SYNTHETIC\n"
        "\n"
        "2026-W47,alobo,,4,SYNTHETIC\n"),
    "tab separated with a municipality column": ("sparse", "week\tmunicipality\tbarangay\tcases\n2026-W46\tDARAGA\tAlcala\t1\n"),
    "every kind of bad cell": ("sparse", "week,barangay,purok,cases,data_label\n"
        "2026-W99,Alcala,,1,SYNTHETIC\n"
        "2026-W45,Nowhere,,1,SYNTHETIC\n"
        "2026-W45,Alcala,,-1,SYNTHETIC\n"
        "2026-W45,Alcala,,1.5,SYNTHETIC\n"
        "2026-W45,Alcala,,1,REAL\n"),
    "the same row twice, and a total beside puroks": ("sparse", "week,barangay,purok,cases\n"
        "2026-W45,Alcala,,1\n2026-W45,Alcala,,2\n2026-W46,Alcala,,1\n2026-W46,Alcala,Purok 1,1\n"),
    "one purok written two ways is the same row twice": ("sparse", "week,barangay,purok,cases\n"
        "2026-W45,Alcala,Purok 1,1\n2026-W45,Alcala,  purok   1 ,2\n"),
    "a purok with accents and punctuation is taken": ("sparse", "week,barangay,purok,cases\n"
        "2026-W45,Alcala,\"Sitio Ñ. 2-A (Upper), #3\",1\n"),
    "a purok name that is too long, or holds other characters": ("sparse", "week,barangay,purok,cases\n"
        "2026-W45,Alcala,Purok 1 beside the house next to the old chapel,1\n"
        "2026-W45,Alcala,Purok <2>,1\n"),
    "a missing row is refused": ("complete", "week,barangay,cases\n2026-W45,Alcala,1\n"),
    "an unknown column": ("sparse", "week,barangay,cases,name\n2026-W45,Alcala,1,x\n"),
    "no rows": ("sparse", "week,barangay,cases\n"),
}


def main() -> None:
    towns = load_towns()
    registry = load_registry(paths.BARANGAYS, towns)
    names = TownNames(registry, load_aliases(paths.ALIASES))
    calendar = WeekCalendar.load(paths.WEEK_CALENDAR)
    DARAGA = "0500503000"
    mine = sorted(b.psgc for b in registry if b.town_psgc == DARAGA)

    out = {"town": DARAGA, "data_label": "SYNTHETIC", "barangays_in_town": len(mine), "cases": []}
    for title, (mode, text) in CASES.items():
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "file.csv"
            path.write_text(text, encoding="utf-8", newline="")
            try:
                if "\t" in text:  # the app also takes text pasted from a spreadsheet; Python reads the comma form of it
                    path.write_text(text.replace("\t", ","), encoding="utf-8", newline="")
                data = load_weekly_counts(path, registry=registry, names=names, calendar=calendar, data_label="SYNTHETIC", towns=[DARAGA], mode=mode)
            except CaseDataError as e:
                result = {"problems": len(e.problems)}
            else:
                frame = data.barangay_weeks
                result = {
                    "first_week": data.summary.first_week, "last_week": data.summary.last_week, "rows_in_file": data.summary.rows_in_file,
                    "filled_zeros": data.summary.filled_zeros, "total_cases": data.summary.total_cases, "barangay_weeks": len(frame),
                    "nonzero": [[r.psgc, r.week_label, int(r.cases)] for r in frame.itertuples() if r.cases],
                    "puroks": [[r.psgc, r.week_label, r.purok, int(r.cases)] for r in data.purok_weeks.itertuples()],
                }
            out["cases"].append({"title": title, "missing_rows": "zero" if mode == "sparse" else "error", "text": text, "expected": result})

    (paths.ROOT / "tests" / "fixtures" / "shared" / "case_load.json").write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    for c in out["cases"]:
        print(c["title"], "->", {k: v for k, v in c["expected"].items() if k not in ("nonzero", "puroks")})


if __name__ == "__main__":
    main()
