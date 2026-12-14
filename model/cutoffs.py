"""Cut-offs that turn the model's probability into the four risk levels and Tier 1.

    .venv\\Scripts\\python -m model.cutoffs                      (the SYNTHETIC case file)
    .venv\\Scripts\\python -m model.cutoffs --cases data/private/file.csv --label REAL

A boundary is the lowest probability of its level: Low is below Moderate. Tier 1 is Elevated or High,
or an open Tier 2 cluster; Tier 2 itself stays the case rule. One set of boundaries serves every town.

At each fold the boundaries come only from earlier folds' predictions whose outcome was already known
then, so no test week helps choose its own cut-off. Uses saved predictions. Writes <LABEL>_cutoffs.md
and .csv, and the `cut_offs` field of the model file (nothing else in that file).
"""

from __future__ import annotations

import argparse
import sys

import numpy as np
import pandas as pd

from model import paths
from model import ranking_metrics as rm
from model.evaluate import _cell, _markdown, collect
from model.export import load_model, output_dirs, write_model
from model.fairness import GROUPS, size_groups
from model.registry import load_registry
from model.replay import case_panel, tier1_measure, tier1_pool, town_inputs, two_tier_inputs
from model.run_model import case_files, prepare, synthetic_case_file
from model.splits import SplitSettings

# fixed before the report was run
LEVELS = ("Low", "Moderate", "Elevated", "High")
BOUNDED = ("moderate", "elevated", "high")
MULTIPLES = (2, 5, 10)  # of the base rate: the default
PRECISION_TARGETS = (0.05, 0.15, 0.30)  # share of the weeks at or above the boundary that are positive
WORKLOADS = (2, 5, 10)  # Tier 1 barangays a week per town from the model alone, repeats included
MIN_PAST_WEEKS = 52
MIN_PAST_POSITIVES = 50
DEFAULT = "base-rate multiples"
PRECISION = "precision targets"
METHODS = (DEFAULT, PRECISION, *[f"workload, {w} a week" for w in WORKLOADS])
WITH_LEVELS = (DEFAULT, PRECISION)  # the workload methods set only the Tier 1 boundary


# ---- the boundaries ---------------------------------------------------------------------------------------

def base_rate_boundaries(y: np.ndarray) -> list[float]:
    base = float(np.mean(y))
    return [min(m * base, 1.0) for m in MULTIPLES]


def precision_boundaries(p: np.ndarray, y: np.ndarray) -> list[float | None]:
    """For each target, the lowest probability at or above which the positive share reaches it; None if
    no probability does."""
    order = np.argsort(-p, kind="stable")
    sorted_p, share = p[order], np.cumsum(y[order]) / np.arange(1, len(p) + 1)
    last_of_value = np.append(sorted_p[1:] != sorted_p[:-1], True)  # rows with one probability stay together
    out = []
    for target in PRECISION_TARGETS:
        reached = np.flatnonzero(last_of_value & (share >= target))
        out.append(float(sorted_p[reached[-1]]) if len(reached) else None)
    return out


def workload_boundary(p: np.ndarray, town_weeks: int, per_week: float) -> float:
    """The probability at or above which there are, on average, `per_week` rows per town and week."""
    take = min(max(int(round(per_week * town_weeks)), 1), len(p))
    return float(np.partition(p, len(p) - take)[len(p) - take])


def boundaries(past: pd.DataFrame) -> dict[str, list[float | None]]:
    """Every method's (moderate, elevated, high) from rows with `model`, `y`, `town_psgc`, `origin`."""
    p, y = past["model"].to_numpy(dtype=float), past["y"].to_numpy(dtype=float)
    town_weeks = len(past[["town_psgc", "origin"]].drop_duplicates())
    out = {DEFAULT: base_rate_boundaries(y), PRECISION: precision_boundaries(p, y)}
    for w, name in zip(WORKLOADS, METHODS[2:]):
        out[name] = [None, workload_boundary(p, town_weeks, w), None]
    return out


def level_of(p: np.ndarray, bounds: list[float | None]) -> np.ndarray:
    """0 (Low) to 3 (High). A level without a boundary is never given."""
    out = np.zeros(len(p), dtype=int)
    for level, bound in enumerate(bounds, start=1):
        if bound is not None:
            out[p >= bound] = level
    return out


def fold_boundaries(rows: pd.DataFrame) -> dict[int, dict]:
    """fold start -> boundaries, for the folds with enough earlier predictions of known outcome.
    `rows` needs `fold_start` and `label_known` (the week the outcome of a row became known)."""
    out = {}
    for start in sorted(rows["fold_start"].unique()):
        past = rows[rows["label_known"] <= start]
        if past["origin"].nunique() >= MIN_PAST_WEEKS and past["y"].sum() >= MIN_PAST_POSITIVES:
            out[int(start)] = boundaries(past)
    return out


def model_cut_offs(predictions: pd.DataFrame) -> dict | None:
    """The model file's `cut_offs`: the default method on every test prediction with a known outcome
    (columns `y` and `p_logistic` or `model`). None when there are too few positives."""
    known = predictions[predictions["y"].notna()]
    positives = int(known["y"].sum())
    if positives < MIN_PAST_POSITIVES:
        return None
    y = known["y"].to_numpy(dtype=float)
    return {
        "status": "PROVISIONAL",
        "method": "multiples of the base rate of the walk-forward test weeks",
        "base_rate": float(y.mean()),
        "multiples": dict(zip(BOUNDED, MULTIPLES)),
        **dict(zip(BOUNDED, base_rate_boundaries(y))),
        "rule": "a probability at or above a boundary has that level; below moderate is Low",
        "tier1_from": "elevated",
        "rows": len(known),
        "positives": positives,
    }


# ---- what the boundaries do on the test weeks -------------------------------------------------------------

def level_counts(levels: np.ndarray) -> dict[str, np.ndarray]:
    """From (week, barangay) levels: per level, barangays per week; and the busiest week, the first
    with the most barangays at Elevated or above."""
    per_week = np.stack([(levels == i).sum(axis=1) for i in range(len(LEVELS))], axis=1)
    busiest = int(np.argmax(per_week[:, 2:].sum(axis=1)))
    return {"median": np.median(per_week, axis=0), "most": per_week.max(axis=0), "busiest": per_week[busiest], "week": busiest}


def assess(ranked: pd.DataFrame, labels: pd.DataFrame, panels: dict, by_fold: dict, towns, registry, *,
           resamples: int = rm.RESAMPLES) -> pd.DataFrame:
    """Long format: part, rows, scope, method, level, measure, value, low, high, number."""
    groups = size_groups(registry)
    judged_rows = ranked[ranked["fold_start"].isin(by_fold)].reset_index(drop=True)
    week_values = np.unique(judged_rows["origin"].to_numpy())
    counts = rm.week_counts(len(week_values), resamples)
    present = [t for t in towns if t.psgc in set(judged_rows["town_psgc"])]
    scopes = [(t.name, [t]) for t in present] + ([("All towns", present)] if len(present) > 1 else [])
    p = judged_rows["model"].to_numpy(dtype=float)
    out: list[dict] = []

    def add(part, scope, method, measure, value, *, rows="all rows", level="", low=np.nan, high=np.nan, number=np.nan):
        out.append({"part": part, "rows": rows, "scope": scope, "method": method, "level": level, "measure": measure,
                    "value": value, "low": low, "high": high, "number": number})

    for method in METHODS:
        level = np.zeros(len(p), dtype=int)
        for start, bounds in by_fold.items():
            here = (judged_rows["fold_start"] == start).to_numpy()
            level[here] = level_of(p[here], bounds[method])
        frame = judged_rows.assign(level=level)

        for i, name in enumerate(BOUNDED, start=1):
            values = np.array([b[method][i - 1] for b in by_fold.values() if b[method][i - 1] is not None], dtype=float)
            if method in WITH_LEVELS or name == "elevated":
                for measure, value in (("lowest", values.min() if len(values) else np.nan), ("median", np.median(values) if len(values) else np.nan),
                                       ("highest", values.max() if len(values) else np.nan), ("folds_without", len(by_fold) - len(values))):
                    add("boundary", "All towns", method, measure, float(value), level=LEVELS[i], number=len(by_fold))

        for rows_name, rule_name in (("all rows", "all rows"), ("usual-high rows only", "usual_high")):
            mine = frame if rows_name == "all rows" else frame[frame["label_rule"] == rule_name]
            for scope, members in scopes:
                of_scope = mine[mine["town_psgc"].isin([t.psgc for t in members])]
                if method in WITH_LEVELS:
                    for i, name in enumerate(LEVELS):
                        at = of_scope[of_scope["level"] == i]
                        add("level", scope, method, "share_of_barangay_weeks", len(at) / len(of_scope), rows=rows_name, level=name, number=len(at))
                        add("level", scope, method, "share_positive", float(at["y"].mean()) if len(at) else np.nan, rows=rows_name, level=name,
                            number=len(at))
            parts, size = {}, {}
            for t in present:
                town_rows = frame[frame["town_psgc"] == t.psgc].sort_values(["origin", "psgc"], kind="stable")
                data = two_tier_inputs(town_rows, panels[t.psgc])
                grid = town_rows["level"].to_numpy().reshape(len(data["weeks"]), len(data["codes"]))
                rule = (grid >= 2) | data["active"] | data["possible"]
                size[t.psgc] = np.array([GROUPS.index(groups[c]) for c in data["codes"]])
                parts[t.psgc] = tier1_measure(data, town_inputs(town_rows, labels, rule_name), rule, rule[None], size[t.psgc], week_values)
                if rows_name == "all rows":
                    if method in WITH_LEVELS:
                        counted = level_counts(grid)
                        for i, name in enumerate(LEVELS):
                            for measure in ("median", "most", "busiest"):
                                add("weekly", t.name, method, measure, float(counted[measure][i]), level=name, number=len(data["codes"]))
                    for measure, value in (("median", np.median(rule.sum(axis=1))), ("most", rule.sum(axis=1).max())):
                        add("weekly", t.name, method, measure, float(value), level="Tier 1", number=len(data["codes"]))
            for scope, members in scopes:
                replayed = np.isin(week_values, judged_rows[judged_rows["town_psgc"].isin([t.psgc for t in members])]["origin"])
                shares, load = tier1_pool([parts[t.psgc] for t in members], counts, replayed)
                for (group, measure), (value, sample, number) in shares.items():
                    if group == "all" and measure in (f"onsets_before_w{rm.LOOKBACK_WEEKS}", "no_cases_in_next_2_weeks"):
                        low, high = rm.interval(sample)
                        add("tier1", scope, method, measure, value, rows=rows_name, low=low, high=high, number=number)
                for (group, measure), value in load.items():
                    add("tier1", scope, method, measure, value, rows=rows_name, level="" if group == "all" else group)
    return pd.DataFrame(out)


def report(table: pd.DataFrame, final: dict | None, label: str, judged: dict) -> str:
    banner = "**SYNTHETIC data: made-up cases. These numbers show that the procedure runs; they do not say which cut-off is right.**" if label == "SYNTHETIC" else ""
    w = rm.LOOKBACK_WEEKS
    out = [f"# {label} cut-offs", "", banner, "",
           "## Rules, fixed before running", "",
           "- Levels: Low, Moderate, Elevated, High; a boundary is the lowest probability of its level. One set for every town.",
           "- **Tier 1:** Elevated or High, or an open Tier 2 cluster. Tier 2 stays the case rule.",
           f"- **{DEFAULT}** (default): {', '.join(f'{m}x' for m in MULTIPLES)} the base rate.",
           f"- **{PRECISION}:** the lowest probability at or above which {', '.join(f'{t:.0%}' for t in PRECISION_TARGETS)} of barangay-weeks were positive.",
           f"- **workload:** the Elevated boundary giving {', '.join(map(str, WORKLOADS))} barangays a week per town from the model alone, on average, "
           "repeats included. The health office's real workload is not known.",
           f"- **Training weeks only:** each fold uses earlier folds' predictions whose outcome was known when it began, at least {MIN_PAST_WEEKS} weeks "
           f"and {MIN_PAST_POSITIVES} positives. Judged: {judged['weeks']} test weeks in {judged['folds']} folds; {judged['skipped']} earlier test weeks are not.",
           f"- **Where each number comes from.** In this report, a fold's boundaries use only decision weeks before the fold begins, and only those "
           "whose outcome was known by then. The model file is different: its base rate is taken from every test week with a known outcome, "
           f"decision weeks {judged['base_from']} to {judged['base_to']}, including the weeks judged here. It is meant for weeks after those, "
           "so the tables below do not measure the model file's own values.",
           "- Levels come from the probability alone; an open cluster adds a barangay to Tier 1 without changing its level.",
           "- **Positive by the outbreak label:** the share of the level's barangay-weeks the label marks as an outbreak in the weeks ahead. It is not "
           "the share followed by any case.",
           "- Intervals: 95%, from resamples of whole weeks. They do not cover the choice of boundaries.", ""]

    out += [f"## Written to the model file [{label}]", ""]
    if final:
        out += [f"PROVISIONAL. Base rate {final['base_rate']:.4f} ({final['positives']} positives in {final['rows']:,} test rows): "
                + ", ".join(f"{name.title()} from {final[name]:.4f}" for name in BOUNDED) + ".", ""]
    else:
        out += ["None: too few positives.", ""]

    def pick(part, **where):
        at = table[table["part"] == part]
        for key, value in where.items():
            at = at[at[key] == value]
        return at.iloc[0]

    def num(value, digits=3):
        return "n/a" if pd.isna(value) else f"{value:.{digits}f}"

    out += [f"## How the boundaries moved between folds [{label}]", ""]
    out += _markdown(["method", "boundary", "lowest", "median", "highest", "folds without it"],
                     [[m, level, *[num(pick("boundary", method=m, level=level, measure=x)["value"], 4) for x in ("lowest", "median", "highest")],
                       num(pick("boundary", method=m, level=level, measure="folds_without")["value"], 0)]
                      for m in METHODS for level in (LEVELS[1:] if m in WITH_LEVELS else ["Elevated"])])

    scopes = list(table[table["part"] == "tier1"]["scope"].unique())
    towns = list(table[table["part"] == "weekly"]["scope"].unique())
    out += [f"## Barangays in each level in a week [{label}]", "",
            "*Typical* is the median over judged weeks. *Most* is each level's own maximum. *Busiest week* is the one week with the most "
            "barangays at Elevated or above, split by level.", ""]
    for town in towns:
        size = pick("weekly", scope=town)["number"]
        out += [f"### {town}, {size:.0f} barangays [{label}]", ""]
        body = []
        for method in METHODS:
            for level in ([*LEVELS, "Tier 1"] if method in WITH_LEVELS else ["Tier 1"]):
                cell = {x: pick("weekly", scope=town, method=method, level=level, measure=x)["value"] for x in ("median", "most")}
                busiest = "" if level == "Tier 1" else num(pick("weekly", scope=town, method=method, level=level, measure="busiest")["value"], 0)
                body.append([method, level, num(cell["median"], 1), num(cell["most"], 0), busiest])
        out += _markdown(["method", "level", "typical week", "most", "busiest week"], body)

    for rows_name in ("all rows", "usual-high rows only"):
        for scope in scopes:
            here = {"rows": rows_name, "scope": scope}
            out += [f"## {scope}, {rows_name} [{label}]", "", "Levels:", ""]
            out += _markdown(["method", "level", "share of barangay-weeks", "positive by the outbreak label"],
                             [[m, level, num(pick("level", method=m, level=level, measure="share_of_barangay_weeks", **here)["value"]),
                               num(pick("level", method=m, level=level, measure="share_positive", **here)["value"])]
                              for m in WITH_LEVELS for level in LEVELS])
            onsets = pick("tier1", method=DEFAULT, measure=f"onsets_before_w{w}", **here)["number"]
            out += [f"Tier 1 ({onsets:.0f} onsets):", ""]
            body = []
            for m in METHODS:
                load = {x: pick("tier1", method=m, measure=x, level="", **here)["value"]
                        for x in ("recommended_per_week", "new_per_week", "repeated_per_week", "most_in_a_week")}
                body.append([m, num(load["recommended_per_week"], 1), num(load["new_per_week"], 1), num(load["repeated_per_week"], 1),
                             num(load["most_in_a_week"], 0), _cell(pick("tier1", method=m, measure=f"onsets_before_w{w}", **here)),
                             _cell(pick("tier1", method=m, measure="no_cases_in_next_2_weeks", **here)),
                             *[num(pick("tier1", method=m, measure="share_of_recommendations", level=g, **here)["value"]) for g in GROUPS]])
            out += _markdown(["method", "a week", "new", "still recommended", "most in a week", f"onsets reached, W = {w}",
                              "no cases in the next 2 weeks", *[f"{g} third" for g in GROUPS]], body)
    return "\n".join(out)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Choose and judge the risk-level cut-offs.")
    parser.add_argument("--cases", action="append", help="a weekly case file; repeat for several (default: the SYNTHETIC file)")
    parser.add_argument("--label", choices=["SYNTHETIC", "REAL"], default="SYNTHETIC")
    parser.add_argument("--mode", action="append")
    parser.add_argument("--delay", action="append", type=int)
    parser.add_argument("--town", action="append")
    args = parser.parse_args(argv)
    if args.label == "REAL" and not args.cases:
        sys.exit("--label REAL needs --cases with the real file")
    files = case_files(args.cases or [str(synthetic_case_file())], args.delay, args.town, args.mode)
    model_dir, folder = output_dirs(args.label)
    split = SplitSettings()
    ranked, labels, towns, _, run_facts = collect(files, args.label, split, folder / "eval")
    registry = load_registry(paths.BARANGAYS, towns)
    delays = sorted(set(run_facts["delays"].values()))
    if len(delays) != 1:
        sys.exit("the cut-offs need the same reporting delay in every file")

    dataset, data, _, calendar = prepare(files, args.label)
    ranked = ranked.merge(dataset.rows[["psgc", "origin", "label_known"]], on=["psgc", "origin"], how="left", validate="one_to_one")
    panels = {t: case_panel(data, calendar, sorted(ranked[ranked["town_psgc"] == t]["psgc"].unique()), delays[0])
              for t in sorted(ranked["town_psgc"].unique())}
    by_fold = fold_boundaries(ranked)
    if not by_fold:
        sys.exit("no fold has enough earlier predictions to choose cut-offs")
    weeks = ranked[ranked["fold_start"].isin(by_fold)]["origin"].nunique()
    judged = {"folds": len(by_fold), "weeks": weeks, "skipped": ranked["origin"].nunique() - weeks}

    known = ranked.loc[ranked["y"].notna(), "origin"].astype(int)
    judged["base_from"], judged["base_to"] = calendar.weeks[known.min()].label, calendar.weeks[known.max()].label
    table = assess(ranked, labels, panels, by_fold, towns, registry)
    final = model_cut_offs(ranked)
    text = report(table, final, args.label, judged)
    table.insert(0, "data_label", args.label)
    table.to_csv(folder / f"{args.label}_cutoffs.csv", index=False, lineterminator="\n")
    (folder / f"{args.label}_cutoffs.md").write_text(text + "\n", encoding="utf-8", newline="\n")

    model_path = model_dir / f"{args.label}_model.json"
    if model_path.exists():
        document = load_model(model_path)
        document["cut_offs"] = final
        write_model(document, model_path)
    print(f"Wrote {args.label}_cutoffs.md and .csv in {folder.relative_to(paths.ROOT)}"
          + (f"; cut_offs in {model_path.relative_to(paths.ROOT)}" if model_path.exists() else "; no model file to fill"))


if __name__ == "__main__":
    main()
