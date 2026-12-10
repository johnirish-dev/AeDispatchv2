"""Does the ranking serve small barangays as well as large ones?

    .venv\\Scripts\\python -m model.fairness                      (the SYNTHETIC case file)
    .venv\\Scripts\\python -m model.fairness --cases data/private/file.csv --label REAL

The label asks for at least 3 cases, which a populous barangay reaches more easily. Each town's
barangays are split by population into three groups of (nearly) equal number; the ranking is the
main run's, over the whole town, and this report only looks at who ends up in the top k and whose
positives are found. Uses the main run's saved predictions. Writes <LABEL>_fairness.md and
<LABEL>_fairness.csv.
"""

from __future__ import annotations

import argparse
import sys

import numpy as np
import pandas as pd

from model import paths
from model import ranking_metrics as rm
from model.evaluate import _cell, _markdown, collect, town_ks
from model.export import output_dirs
from model.registry import Barangay, load_registry
from model.run_model import case_files, synthetic_case_file
from model.splits import SplitSettings

GROUPS = ["small", "middle", "large"]  # fixed before running: thirds by population within each town
METHODS = ["model", "case_only", "last_week", "se1_formula", "random"]


def size_groups(registry: list[Barangay]) -> dict[str, str]:
    """psgc -> small, middle or large, by population within its town."""
    out = {}
    for town in sorted({b.town_psgc for b in registry}):
        ordered = sorted((b for b in registry if b.town_psgc == town), key=lambda b: (b.population, b.psgc))
        for name, part in zip(GROUPS, np.array_split(np.arange(len(ordered)), len(GROUPS))):
            out.update({ordered[i].psgc: name for i in part})
    return out


def _share(counts: np.ndarray, top: np.ndarray, bottom: np.ndarray) -> tuple[float, np.ndarray]:
    """top/bottom (sums per week) and its value in every resample."""
    with np.errstate(invalid="ignore", divide="ignore"):
        point = float(top.sum() / bottom.sum()) if bottom.sum() else float("nan")
        return point, (counts @ top) / (counts @ bottom)


def town_fairness(ranked: pd.DataFrame, labels: pd.DataFrame, group_of: dict[str, str], ks: list[int], methods=METHODS,
                  *, draws: int = rm.TIE_DRAWS, resamples: int = rm.RESAMPLES) -> list[dict]:
    """Long-format rows for one town: group, k, method, measure, value, low, high."""
    ranked = ranked.reset_index(drop=True)
    week_values = np.unique(ranked["origin"].to_numpy())
    g = rm.grouped(ranked, week_values)
    keys = rm.tie_keys(len(ranked), draws)
    counts = rm.week_counts(g.weeks, resamples)
    mine = ranked["psgc"].map(group_of).to_numpy()
    pair = list(zip(ranked["psgc"], ranked["origin"].astype(int)))
    evaluated = set(pair)
    onsets, _ = rm.find_onsets(labels[labels["psgc"].isin(set(ranked["psgc"]))], evaluated, rm.CENSOR_WEEKS)
    onsets = [(code, onset, [w for w in weeks if w >= onset - rm.LOOKBACK_WEEKS]) for code, onset, weeks in onsets]
    onset_week = np.searchsorted(week_values, np.array([o for _, o, _ in onsets], dtype=int))
    onset_group = np.array([group_of[code] for code, _, _ in onsets])

    def per_week(values: np.ndarray, week: np.ndarray = g.week) -> np.ndarray:
        return np.bincount(week, weights=values.astype(float), minlength=g.weeks)

    out: list[dict] = []

    def add(group, k, method, measure, point, sample=None):
        low, high = rm.interval(sample) if sample is not None else (np.nan, np.nan)
        out.append({"group": group, "k": k, "method": method, "measure": measure, "value": point, "low": low, "high": high})

    for method in methods:
        exact = method == "random"  # every row ties: worked out exactly instead of drawn
        score = ranked[method].to_numpy(dtype=float)
        for group in GROUPS:
            part = ranked[mine == group].reset_index(drop=True)
            if part["y"].sum():
                part_g = rm.grouped(part, week_values)
                add(group, "", method, "pr_auc_within_group", *(rm.random_pr_auc(part_g, counts) if exact
                    else rm.pr_auc(part[method].to_numpy(dtype=float), part_g, rm.tie_keys(len(part), draws), counts)))
        for k in ks:
            if exact:
                chosen = rm.random_in_top_k(g, k)  # the chance each row is in the top k
            else:
                tops = [rm.ranks_in_group(score, key, g.group) <= k for key in keys]
                chosen = np.mean(tops, axis=0)  # how often each row is in the top k
            caught = np.zeros(len(onsets))
            if onsets:
                if exact:
                    caught = rm.random_onset_results(dict(zip(pair, chosen)), onsets)[0].mean(axis=0)
                else:
                    sets = [{pair[i] for i in np.flatnonzero(top)} for top in tops]
                    caught = rm.onset_results(sets, onsets)[0].mean(axis=0)
            recall = {}
            for group in GROUPS:
                inside = mine == group
                add(group, k, method, "share_of_top_k", *_share(counts, per_week(chosen * inside), per_week(chosen)))
                recall[group] = _share(counts, per_week(chosen * g.y * inside), per_week(g.y * inside))
                add(group, k, method, "recall_at_k", *recall[group])
                add(group, k, method, "precision_of_picks", *_share(counts, per_week(chosen * g.y * inside), per_week(chosen * inside)))
                if onsets:
                    these = (onset_group == group).astype(float)
                    add(group, k, method, "onsets_caught_share", *_share(
                        counts, per_week(caught * these, onset_week), per_week(these, onset_week)))
            add("large minus small", k, method, "recall_at_k", recall["large"][0] - recall["small"][0], recall["large"][1] - recall["small"][1])

    onset_count = {group: int((onset_group == group).sum()) for group in GROUPS}
    for group in GROUPS:
        inside = mine == group
        add(group, "", "", "barangays", int(ranked.loc[inside, "psgc"].nunique()))
        add(group, "", "", "rows", int(inside.sum()))
        add(group, "", "", "positive_rows", int(g.y[inside].sum()))
        add(group, "", "", "positive_rate", float(g.y[inside].mean()) if inside.any() else np.nan)
        add(group, "", "", "share_of_positives", float(g.y[inside].sum() / g.y.sum()) if g.y.sum() else np.nan)
        add(group, "", "", "onsets", onset_count[group])
    return out


def fairness(ranked: pd.DataFrame, labels: pd.DataFrame, towns, registry: list[Barangay], methods=METHODS, **kw) -> pd.DataFrame:
    """Every town on all rows and on usual-high rows only, with each group's population."""
    group_of = size_groups(registry)
    people = {}
    for b in registry:
        key = (b.town_psgc, group_of[b.psgc])
        people[key] = people.get(key, 0) + b.population
    table = []
    for rows_name in ("all rows", "usual-high rows only"):
        keep = ranked if rows_name == "all rows" else ranked[ranked["label_rule"] == "usual_high"]
        these = labels if rows_name == "all rows" else labels[labels["label_rule"] == "usual_high"]
        for town in towns:
            mine = keep[keep["town_psgc"] == town.psgc]
            if not len(mine) or mine["y"].sum() == 0:
                continue
            print(f"  fairness: {town.name}, {rows_name}", flush=True)
            lines = town_fairness(mine, these, group_of, list(town_ks(town)), methods, **kw)
            lines += [{"group": group, "k": "", "method": "", "measure": "population", "value": people[(town.psgc, group)],
                       "low": np.nan, "high": np.nan} for group in GROUPS]
            table += [{"rows": rows_name, "scope": town.name, **line} for line in lines]
    return pd.DataFrame(table)


def report(table: pd.DataFrame, towns, label: str) -> str:
    banner = "**SYNTHETIC data: made-up cases. These numbers show that the code runs; they are not findings.**" if label == "SYNTHETIC" else ""
    out = [f"# {label} fairness by barangay size", "", banner, "", "## Rules, fixed before running", "",
           "- Each town's barangays are split by 2020 population into small, middle and large thirds (by number of barangays).",
           "- Ranking is over the whole town, as in the main run; nothing is refitted or re-ranked per group.",
           "- **Share of top k:** the group's share of all the places in the weekly top k, over all test weeks. **Recall:** the share of the "
           "group's positive rows that were in the top k. **Precision of picks:** the share of the group's places that were positive. "
           f"**Onsets caught:** in the top k within {rm.LOOKBACK_WEEKS} weeks before. **PR-AUC within group** ranks only that group's rows; "
           "compare it with the group's positive rate, which differs between groups.",
           "- 95% intervals from resamples of whole weeks; ties random, and random itself worked out exactly, as in the main report.", ""]
    cases = table[["rows", "scope"]].drop_duplicates()
    ks = {town.name: town_ks(town) for town in towns}
    for rows_name, scope in cases.itertuples(index=False):
        mine = table[(table["rows"] == rows_name) & (table["scope"] == scope)]

        def value(group, measure, k="", method=""):
            hit = mine[(mine["group"] == group) & (mine["measure"] == measure) & (mine["k"].astype(str) == str(k)) & (mine["method"] == method)]
            return hit.iloc[0] if len(hit) else None

        out += [f"## {scope}, {rows_name} [{label}]", ""]
        body = []
        for group in GROUPS:
            get = lambda measure: value(group, measure)["value"]
            body.append([group, f"{get('barangays'):.0f}", f"{get('population'):,.0f}", f"{get('positive_rows'):.0f}",
                         f"{get('positive_rate'):.4f}", f"{get('positive_rows') / get('population') * 1000:.2f}",
                         f"{get('share_of_positives'):.3f}", f"{get('onsets'):.0f}"])
        out += _markdown(["group", "barangays", "population", "positive rows", "positive rate", "positive rows per 1,000 people",
                          "share of positives", "onsets"], body)
        methods = [m for m in METHODS if m in set(mine["method"])]
        cell = lambda line: "n/a" if line is None else _cell(line)
        out += [f"PR-AUC within group [{label}]", ""]
        out += _markdown(["method", *GROUPS], [[m, *[cell(value(g, "pr_auc_within_group", "", m)) for g in GROUPS]] for m in methods])
        for k, meaning in ks[scope].items():
            out += [f"### k = {k} ({meaning}) [{label}]", ""]
            for measure, title in (("share_of_top_k", "Share of top k"), ("recall_at_k", "Recall"),
                                   ("precision_of_picks", "Precision of picks"), ("onsets_caught_share", "Onsets caught")):
                extra = ["large minus small"] if measure == "recall_at_k" else []
                out += [f"{title} [{label}]", ""]
                out += _markdown(["method", *GROUPS, *extra],
                                 [[m, *[cell(value(g, measure, k, m)) for g in [*GROUPS, *extra]]] for m in methods])
    return "\n".join(out)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Fairness of the ranking by barangay size.")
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
    ranked, labels, towns, _, _ = collect(files, args.label, SplitSettings(), folder / "eval")
    registry = load_registry(paths.BARANGAYS, towns)
    table = fairness(ranked, labels, towns, registry)
    table.insert(0, "data_label", args.label)
    table.to_csv(folder / f"{args.label}_fairness.csv", index=False, lineterminator="\n")
    (folder / f"{args.label}_fairness.md").write_text(report(table, towns, args.label) + "\n", encoding="utf-8", newline="\n")
    print(f"Wrote {args.label}_fairness.md and {args.label}_fairness.csv in {folder.relative_to(paths.ROOT)}")


if __name__ == "__main__":
    main()
