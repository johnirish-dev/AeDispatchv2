"""Builds the rows, runs the walk-forward folds and writes the model file and tables.

    .venv\\Scripts\\python -m model.run_model                      (the SYNTHETIC case file)
    .venv\\Scripts\\python -m model.run_model --cases data/private/file.csv --label REAL

Towns may send separate files: repeat --cases, and give --delay (and --town for a file without a
municipality column) once per file, in the same order. A single --delay or --mode applies to all.
Each town's delay is read back from the data and recorded in the model file.

Reads local files only. Prints fold sizes and positive counts per town, never performance
figures (that is Stage 7).
"""

from __future__ import annotations

import argparse
import sys
from dataclasses import dataclass
from pathlib import Path

import pandas as pd

from model import paths
from model.cases import DEFAULT_REPORTING_DELAY_WEEKS, MODES, CaseData, combine, load_weekly_counts
from model.export import final_model, model_document, output_dirs, prediction_fixture, scores_table, write_model
from model.features import Dataset, Settings, build_dataset
from model.names import TownNames, load_aliases
from model.registry import load_registry
from model.spatial import Adjacency, load_adjacency
from model.splits import SplitSettings, usable_rows
from model.towns import load_towns
from model.train import run_walk_forward
from model.week_calendar import WeekCalendar
from model.weather import StoredMunicipalWeather, weekly_weather


def synthetic_case_file() -> Path:
    files = sorted(paths.SYNTHETIC_DIR.glob("SYNTHETIC_weekly_cases_*.csv"))
    if len(files) != 1:
        raise FileNotFoundError(f"expected one SYNTHETIC file in {paths.SYNTHETIC_DIR}, found {len(files)}")
    return files[0]


@dataclass(frozen=True)
class CaseFile:
    path: Path
    delay: int = DEFAULT_REPORTING_DELAY_WEEKS
    towns: list[str] | None = None  # only for a file without a municipality column
    mode: str = "complete"


def prepare(cases: Path | list[CaseFile], data_label: str, *, settings: Settings = Settings(), adjacency: Adjacency | None = None):
    """Loads one case file, or several (one per town or group of towns), and builds the model rows.
    Returns (dataset, case data, towns, calendar)."""
    files = cases if isinstance(cases, list) else [CaseFile(Path(cases))]
    towns = load_towns()
    registry = load_registry(paths.BARANGAYS, towns)
    calendar = WeekCalendar.load(paths.WEEK_CALENDAR)
    names = TownNames(registry, load_aliases(paths.ALIASES), towns)
    parts = [
        load_weekly_counts(
            f.path, registry=registry, names=names, calendar=calendar, data_label=data_label,
            towns=f.towns, town_list=towns, mode=f.mode, reporting_delay_weeks=f.delay,
        )
        for f in files
    ]
    data: CaseData = parts[0] if len(parts) == 1 else combine(parts, calendar)
    weather = {code: weekly_weather(StoredMunicipalWeather(code).daily(), calendar) for code, _, _ in data.summary.towns}
    dataset: Dataset = build_dataset(
        data, registry=registry, adjacency=adjacency or load_adjacency(paths.ADJACENCY, registry), weather=weather, calendar=calendar, settings=settings,
    )
    return dataset, data, towns, calendar


def town_delays(data: CaseData, calendar: WeekCalendar) -> dict[str, int]:
    """Each town's reporting delay as it is in the data (not as it was typed)."""
    frame = data.barangay_weeks
    delay = [calendar.index(a) - calendar.index(w) for a, w in zip(frame["available_week"], frame["week_label"])]
    found = frame.assign(delay=delay).groupby("town_psgc")["delay"].unique()
    if any(len(values) != 1 for values in found):
        raise ValueError("a town has more than one reporting delay in its data")
    return {str(town): int(values[0]) for town, values in found.items()}


def input_files(cases: Path | list[Path]) -> dict[str, Path]:
    many = cases if isinstance(cases, list) else [cases]
    named = {"cases": many[0]} if len(many) == 1 else {f"cases_{i}": path for i, path in enumerate(many, start=1)}
    return {
        **named, "barangays.csv": paths.BARANGAYS, "towns.csv": paths.TOWNS,
        "barangay_adjacency.csv": paths.ADJACENCY, "weather manifest.json": paths.WEATHER_MANIFEST,
    }


def case_files(cases: list[str], delays: list[int] | None, towns: list[str] | None, modes: list[str] | None) -> list[CaseFile]:
    """Matches the repeated options to the files, in order."""
    n = len(cases)

    def spread(values, default, option):
        if not values:
            return [default] * n
        if len(values) == 1:
            return values * n
        if len(values) != n:
            raise ValueError(f"{option} was given {len(values)} times for {n} case files")
        return values

    if towns and len(towns) != n:
        raise ValueError(f"--town was given {len(towns)} times for {n} case files; give it once per file (codes separated by commas)")
    return [
        CaseFile(Path(path), delay, town.split(",") if town else None, mode)
        for path, delay, town, mode in zip(
            cases, spread(delays, DEFAULT_REPORTING_DELAY_WEEKS, "--delay"), towns or [None] * n, spread(modes, "complete", "--mode"))
    ]


def main(argv: list[str] | None = None) -> None:
    defaults = SplitSettings()
    parser = argparse.ArgumentParser(description="Train the risk model with walk-forward folds.")
    parser.add_argument("--cases", action="append", help="a weekly case file; repeat for several (default: the SYNTHETIC file)")
    parser.add_argument("--label", choices=["SYNTHETIC", "REAL"], default="SYNTHETIC", help="what the case file holds")
    parser.add_argument("--mode", action="append", choices=list(MODES))
    parser.add_argument("--delay", action="append", type=int, help="reporting delay in weeks, once per file")
    parser.add_argument("--town", action="append", help="town PSGC(s) a file covers (when it has no municipality column)")
    parser.add_argument("--min-train-weeks", type=int, default=defaults.min_train_weeks)
    parser.add_argument("--refit-weeks", type=int, default=defaults.refit_weeks)
    parser.add_argument("--holdout-weeks", type=int, default=defaults.holdout_weeks)
    parser.add_argument("--min-train-positives", type=int, default=defaults.min_train_positives)
    args = parser.parse_args(argv)
    if args.label == "REAL" and not args.cases:
        sys.exit("--label REAL needs --cases with the real file")
    try:
        files = case_files(args.cases or [str(synthetic_case_file())], args.delay, args.town, args.mode)
    except ValueError as e:
        sys.exit(str(e))
    split = SplitSettings(args.min_train_weeks, args.refit_weeks, args.holdout_weeks, args.min_train_positives)

    dataset, data, towns, calendar = prepare(files, args.label)
    print(data.summary.describe())
    names = {t.psgc: t.name for t in towns}
    labelled = dataset.rows[dataset.rows["y"].notna()]
    for town in dataset.towns:
        mine = labelled[labelled["town_psgc"] == town]
        by_year = mine.groupby(mine["origin_week"].str[:4])["y"].sum().astype(int).to_dict()
        print(f"{names[town]}: {int((dataset.rows['town_psgc'] == town).sum()):,} rows, {len(mine):,} labelled, {int(mine['y'].sum())} positive "
              f"(by year {by_year}); {dataset.dropped[town]:,} dropped for a missing feature")
        for rule, group in mine.groupby("label_rule"):
            print(f"    label rule {rule}: {len(group):,} rows, {int(group['y'].sum())} positive")

    result = run_walk_forward(usable_rows(dataset.rows, split), dataset.features, split)
    run = [f for f in result.folds if not f.skipped]
    print(f"Folds: {len(result.folds)} ({len(run)} run, {len(result.folds) - len(run)} skipped)"
          + (f", first test week {calendar.weeks[run[0].start].label}" if run else ": too little data to test"))
    if result.uncalibrated:
        print(f"  {len(result.uncalibrated)} fold(s) could not be calibrated")

    if result.c_edge:
        sides = sorted(set(result.c_edge.values()))
        print(f"WARNING: the regularisation strength C was at the {' and '.join(sides)} value of its grid in {len(result.c_edge)} of {len(run)} folds; "
              "the best value may lie outside the grid (do not widen it on SYNTHETIC data; see HANDOFF)")

    model_dir, table_dir = output_dirs(args.label)
    table_dir.mkdir(parents=True, exist_ok=True)
    if len(result.report):
        report = result.report.copy()
        report.insert(1, "fold_week", [calendar.weeks[i].label for i in report["fold_start"]])
        report.to_csv(table_dir / f"{args.label}_fold_report.csv", index=False, lineterminator="\n")
        totals = report[report["skipped"] == ""].groupby("town_psgc")[["testable_rows", "test_positives"]].sum()
        for town, row in totals.iterrows():
            print(f"  {names[town]}: {int(row['testable_rows']):,} testable rows with {int(row['test_positives'])} positives across the folds run")

    model, train = final_model(dataset, split)
    document = model_document(
        model, train, dataset, split, data_label=args.label, delays=town_delays(data, calendar),
        inputs=input_files([f.path for f in files]), towns=towns, calendar=calendar,
    )
    from model.cutoffs import model_cut_offs  # imported here: model.cutoffs reads this module

    document["cut_offs"] = model_cut_offs(result.predictions)
    model_path = model_dir / f"{args.label}_model.json"
    write_model(document, model_path)
    if args.label == "SYNTHETIC" and not args.cases:
        write_model(prediction_fixture(document), paths.ROOT / "tests" / "fixtures" / "shared" / "model_predict.json")

    # Scores: the out-of-sample fold predictions, plus the final model's view of the latest decision week.
    # each town's own latest week: towns' data can end at different times
    latest = dataset.rows[dataset.rows["origin"] == dataset.rows.groupby("town_psgc")["origin"].transform("max")]
    latest = latest[["psgc", "town_psgc", "origin", "origin_week", "y", "label_rule"]].assign(
        p_logistic=model.probability(latest[dataset.features].to_numpy(dtype=float)), p_boosting=float("nan"), fold_start=-1, source="final model, latest week",
    )
    folds = result.predictions.assign(source="walk-forward")
    for frame, name in ((folds, "scores_walk_forward"), (latest, "scores_latest")):
        if len(frame):
            scores_table(frame, args.label).to_csv(table_dir / f"{args.label}_{name}.csv", index=False, lineterminator="\n")
    print(f"Model: C = {model.c:g}, {'calibrated' if not model.calibration_note else model.calibration_note}; wrote {model_path.relative_to(paths.ROOT)}")
    if model.c_edge:
        print(f"WARNING: the final model's C ({model.c:g}) is the {model.c_edge} value of its grid {list(model.c_grid)}; recorded in the model file as regularisation_c_at_grid_edge")
    print(f"Tables in {table_dir.relative_to(paths.ROOT)}. {args.label} data" + (": the figures above show the code runs; they are not findings." if args.label == "SYNTHETIC" else "."))


if __name__ == "__main__":
    main()
