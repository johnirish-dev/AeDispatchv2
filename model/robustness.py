"""What the model loses without a group of features, and whether the conclusions survive damaged data.

    .venv\\Scripts\\python -m model.robustness                      (the SYNTHETIC case file)
    .venv\\Scripts\\python -m model.robustness --cases data/private/file.csv --label REAL

ABLATION. The model is refitted without the neighbour feature, and without the weather features,
on exactly the rows of the main run, and compared with the full model.

DAMAGED DATA. The case counts are damaged before anything is built from them, so every method
and the model's own training see the damaged counts, while all are judged against the labels of
the undamaged data:
- lost reports: a share of barangay-weeks is recorded as 0 cases;
- under-reporting: each case is recorded only with a given probability.
A longer reporting delay is part of model.sensitivity.

Logistic regression only. Reads local files only. The damaged copies are kept beside the saved
predictions (git-ignored). Writes <LABEL>_robustness.md and <LABEL>_robustness.csv.
"""

from __future__ import annotations

import argparse
import sys
from dataclasses import replace
from pathlib import Path

import numpy as np
import pandas as pd

from model import paths
from model.evaluate import _cell, _markdown, cache_key, cached, collect, evaluate
from model.export import output_dirs
from model.features import FEATURE_DEFINITIONS
from model.run_model import CaseFile, case_files, prepare, synthetic_case_file
from model.sensitivity import HEADLINE, KEYS, RIVALS, family_report, headline_k, lookup, run_family, verdict
from model.splits import SplitSettings, usable_rows
from model.train import run_walk_forward

# fixed before the variants were run
ABLATIONS = {
    "no_neighbours": ["neighbour_rate_4w"],
    "no_weather": ["rain_1_4", "rain_5_8", "temp_1_4", "temp_5_8"],
}
LOST_SHARE = 0.10
RECORDED_PROBABILITY = 0.70
DAMAGE_SEED = 20261209
DEFAULT = "default"
METHODS = ["model", "last_week", "upri", "se1_formula", "random"]


def lose_reports(frame: pd.DataFrame, share: float, rng: np.random.Generator) -> pd.DataFrame:
    """`share` of the barangay-weeks recorded as 0 cases (all purok rows of a chosen one together)."""
    keys = [c for c in ("municipality", "barangay", "week") if c in frame]
    group = frame.groupby(keys, sort=True).ngroup().to_numpy()
    total = int(group.max()) + 1
    lost = rng.choice(total, size=int(round(share * total)), replace=False)
    out = frame.copy()
    out.loc[np.isin(group, lost), "cases"] = "0"
    return out


def under_report(frame: pd.DataFrame, probability: float, rng: np.random.Generator) -> pd.DataFrame:
    """Each case recorded with the given probability (a binomial draw per row)."""
    out = frame.copy()
    out["cases"] = rng.binomial(frame["cases"].str.strip().astype(int).to_numpy(), probability).astype(str)
    return out


DAMAGES = {
    f"{LOST_SHARE:.0%} reports lost": lambda frame, rng: lose_reports(frame, LOST_SHARE, rng),
    f"{RECORDED_PROBABILITY:.0%} of cases recorded": lambda frame, rng: under_report(frame, RECORDED_PROBABILITY, rng),
}


def damaged_files(files: list[CaseFile], name: str, label: str, folder: Path) -> list[CaseFile]:
    folder.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(DAMAGE_SEED)
    slug = "lost" if "lost" in name else "under"
    out = []
    for i, f in enumerate(files):
        frame = pd.read_csv(f.path, dtype=str, keep_default_na=False, encoding="utf-8-sig")
        frame.columns = [c.strip() for c in frame.columns]
        frame = frame[(frame != "").any(axis=1)]
        path = folder / f"{label}_damaged_{slug}_{i}.csv"
        DAMAGES[name](frame, rng).to_csv(path, index=False, lineterminator="\n", encoding="utf-8")
        out.append(replace(f, path=path))
    return out


def judged_by(ranked: pd.DataFrame, truth: pd.DataFrame) -> pd.DataFrame:
    """The ranked rows with the label and label rule of the undamaged data. Damaged data may start
    its folds later (fewer positives to train on) and so rank fewer rows; the comparison is then on
    the rows both rank."""
    out = ranked.drop(columns=["y", "label_rule"]).merge(truth[[*KEYS, "y", "label_rule"]], on=KEYS, how="inner", validate="one_to_one")
    if not len(out):
        raise RuntimeError("the damaged data ranks none of the rows of the undamaged data")
    return out.sort_values(["origin", "psgc"], kind="stable").reset_index(drop=True)


def ablation_scores(files, label: str, split: SplitSettings, folder: Path, base: pd.DataFrame) -> pd.DataFrame:
    """`base` with one score column per ablation, each fitted on the main run's rows."""
    dataset = prepare(files, label)[0]
    rows = usable_rows(dataset.rows, split)
    out = base
    for name, removed in ABLATIONS.items():
        features = [f for f in dataset.features if f not in removed]
        fit = cached(folder, f"{label}_{name}_pred_{cache_key(rows, features, split, False)}.csv",
                     lambda: run_walk_forward(rows, features, split, boosting=False).predictions)
        out = out.merge(fit[[*KEYS, "p_logistic"]].rename(columns={"p_logistic": name}), on=KEYS, how="left", validate="one_to_one")
        if out[name].isna().any():
            raise RuntimeError(f"{name} has no score for some ranked rows")
    return out


def ablation_report(table: pd.DataFrame, facts: dict, label: str) -> list[str]:
    out = [f"## Ablation [{label}]", ""]
    out += _markdown(["variant", "features removed"], [[name, ", ".join(removed)] for name, removed in ABLATIONS.items()])
    out += [
        f"The full model has {len(FEATURE_DEFINITIONS)} features. The optional signals (household, field and symptom reports) are not "
        "features of the model and there is no data for them, so they have nothing to remove and are not run.", "",
        "*Full minus without* is paired on the same rows and resamples. An interval wholly above 0 means the removed features helped.", "",
    ]
    for (rows_name, scope), info in facts.items():
        if info is None:
            continue
        ks = list(info["ks"]) if scope != "All towns" else [headline_k(info)]
        body = []
        for metric in HEADLINE:
            for k in [None] if metric == "pr_auc" else ks:
                full = lookup(table, rows_name, scope, metric, k, "model")
                if full is None:
                    continue
                cells = []
                for name in ABLATIONS:
                    value = lookup(table, rows_name, scope, metric, k, name)
                    gap = lookup(table, rows_name, scope, metric, k, "model", name)
                    cells += [_cell(value), f"{_cell(gap)}: {verdict(gap['low'], gap['high'])}"]
                body.append([metric, "" if k is None else str(k), _cell(full), *cells])
        header = ["metric", "k", "full model"]
        for name in ABLATIONS:
            header += [name, f"full minus {name}"]
        out += [f"### {scope}, {rows_name} [{label}]", ""]
        out += _markdown(header, body)
    return out


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Ablation and robustness to damaged case data.")
    parser.add_argument("--cases", action="append", help="a weekly case file; repeat for several (default: the SYNTHETIC file)")
    parser.add_argument("--label", choices=["SYNTHETIC", "REAL"], default="SYNTHETIC")
    parser.add_argument("--mode", action="append")
    parser.add_argument("--delay", action="append", type=int)
    parser.add_argument("--town", action="append")
    args = parser.parse_args(argv)
    if args.label == "REAL" and not args.cases:
        sys.exit("--label REAL needs --cases with the real file")
    files = case_files(args.cases or [str(synthetic_case_file())], args.delay, args.town, args.mode)
    folder = output_dirs(args.label)[1]
    split = SplitSettings()

    base, labels, towns, _, _ = collect(files, args.label, split, folder / "eval")
    print("ablation", flush=True)
    ablated = ablation_scores(files, args.label, split, folder / "eval", base)
    ablation_table, ablation_facts = evaluate(ablated, labels, towns, methods=["model", *ABLATIONS, "random"])

    frames = {DEFAULT: base}
    for name in DAMAGES:
        print(f"fitting: {name}", flush=True)
        damaged = damaged_files(files, name, args.label, folder / "eval")
        ranked = collect(damaged, args.label, split, folder / "eval", fits=("model",), boosting=False)[0]
        frames[name] = judged_by(ranked, base)
    damage_table, damage_facts, damage_rows = run_family(frames, {n: labels for n in frames}, DEFAULT, towns, METHODS, "damaged data")

    ablation_table.insert(0, "variant", DEFAULT)
    ablation_table.insert(0, "family", "ablation")
    table = pd.concat([ablation_table, damage_table], ignore_index=True)
    table.insert(0, "data_label", args.label)
    table.to_csv(folder / f"{args.label}_robustness.csv", index=False, lineterminator="\n")

    banner = ("**SYNTHETIC data: made-up cases. These numbers show that the code runs; they are not findings. The generator spreads "
              "outbreaks to nearby barangays, so removing the neighbour feature costs something by construction. The synthetic cases do not "
              "depend on weather (the generator uses a seasonal curve, which the model keeps as its own features), so removing the weather "
              "features shows no loss by construction.**")
    out = [f"# {args.label} ablation and robustness", "", banner if args.label == "SYNTHETIC" else "", "",
           "## Rules, fixed before running", "",
           f"- **Verdicts:** on {', '.join(HEADLINE)}: *better* if the 95% interval of the difference is wholly above 0, *worse* if "
           f"wholly below, otherwise *no difference*. Rivals: {', '.join(RIVALS)}.",
           f"- **Damaged data:** lost reports = {LOST_SHARE:.0%} of barangay-weeks recorded as 0; under-reporting = each case recorded "
           f"with probability {RECORDED_PROBABILITY}. One seeded draw of each ({DAMAGE_SEED}), so the spread between draws is not measured.",
           "- Features and training labels come from the damaged counts; every method is judged against the undamaged labels.",
           "- Damaged data can reach the positives needed for the first fold later, so the variants are compared on the rows ranked under "
           "all of them; the default numbers there can differ slightly from the main report.",
           "- A longer reporting delay is in the sensitivity report and is not repeated here.",
           ""]
    out += ablation_report(ablation_table, ablation_facts, args.label)
    out += family_report("Damaged data", damage_table, damage_facts, damage_rows, DEFAULT, args.label)
    (folder / f"{args.label}_robustness.md").write_text("\n".join(out) + "\n", encoding="utf-8", newline="\n")
    print(f"Wrote {args.label}_robustness.md and {args.label}_robustness.csv in {folder.relative_to(paths.ROOT)}")


if __name__ == "__main__":
    main()
