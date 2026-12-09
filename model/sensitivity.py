"""Do the conclusions hold at other reporting delays and other neighbour distances?

    .venv\\Scripts\\python -m model.sensitivity                      (the SYNTHETIC case file)
    .venv\\Scripts\\python -m model.sensitivity --cases data/private/file.csv --label REAL

Two families of variants, each compared on the rows ranked under every one of its variants:
- reporting delay 0, 1, 2 and 3 weeks (weather keeps its own delay);
- neighbours rebuilt with every town at 50 m and at 150 m, in memory only: no file in
  data/registry is changed.
Logistic regression only. Reads local files only; writes <LABEL>_sensitivity.md and
<LABEL>_sensitivity.csv, beside the main evaluation, which it leaves alone.
"""

from __future__ import annotations

import argparse
import sys
from dataclasses import replace

import pandas as pd

from model import paths
from model import ranking_metrics as rm
from model.evaluate import _cell, _markdown, collect, evaluate
from model.export import output_dirs
from model.registry import load_registry
from model.run_model import case_files, synthetic_case_file
from model.spatial import Adjacency, build_adjacency, load_adjacency, load_boundaries, read_overrides
from model.splits import SplitSettings
from model.towns import load_towns, town_of

DELAYS = (0, 1, 2, 3)
TOLERANCES_M = (50.0, 150.0)
DEFAULT = "default"
RIVALS = ["se1_formula", "last_week", "random"]
HEADLINE = ["pr_auc", "precision_at_k", "onset_rows_precision_at_k", "onsets_caught_share_w4"]
DELAY_METHODS = ["model", "case_only", "weather_only", "last_week", "upri", "se1_formula", "random"]
ADJACENCY_METHODS = ["model", "case_only", "weather_only", "last_week", "upri", "se1_formula", "random"]
KEYS = ["psgc", "origin"]


def common_rows(frames: dict[str, pd.DataFrame]) -> pd.MultiIndex:
    """The (barangay, week) pairs ranked under every variant."""
    shared = None
    for frame in frames.values():
        index = pd.MultiIndex.from_frame(frame[KEYS])
        shared = index if shared is None else shared.intersection(index)
    return shared


def restrict(frame: pd.DataFrame, shared: pd.MultiIndex) -> pd.DataFrame:
    keep = pd.MultiIndex.from_frame(frame[KEYS]).isin(shared)
    return frame[keep].sort_values(["origin", "psgc"], kind="stable").reset_index(drop=True)


def variant_facts(frames: dict[str, pd.DataFrame], default: str, shared: pd.MultiIndex) -> list[dict]:
    """Rows each variant loses to the common set, and how many labels differ from the default's."""
    base = restrict(frames[default], shared)
    out = []
    for name, frame in frames.items():
        mine = restrict(frame, shared)
        out.append({
            "variant": name, "rows_ranked": len(frame), "rows_not_shared": len(frame) - len(mine),
            "positives_on_shared_rows": int(mine["y"].sum()), "labels_differing_from_default": int((mine["y"].to_numpy() != base["y"].to_numpy()).sum()),
        })
    return out


def verdict(low: float, high: float) -> str:
    if pd.isna(low) or pd.isna(high):
        return "n/a"
    return "better" if low > 0 else "worse" if high < 0 else "no difference"


def headline_k(info: dict) -> int:
    """The town's capacity, or the smallest k reported where there is none."""
    capacity = [k for k, meaning in info["ks"].items() if meaning == "capacity"]
    return capacity[0] if capacity else min(info["ks"])


def lookup(table: pd.DataFrame, rows: str, scope: str, metric: str, k, method: str, against: str = "") -> pd.Series | None:
    k = "" if metric.endswith("pr_auc") else k
    hit = table[(table["rows"] == rows) & (table["scope"] == scope) & (table["metric"] == metric) & (table["k"].astype(str) == str(k))
                & (table["method"] == method) & (table["against"] == against)]
    return hit.iloc[0] if len(hit) else None


def conclusions(table: pd.DataFrame, facts: dict, variants: list[str], default: str, rows: str = "all rows",
                every_k: bool = False, rivals: list[str] = RIVALS) -> pd.DataFrame:
    """For every scope, headline metric and rival: the verdict of model minus rival in each variant,
    at the scope's headline k, or with `every_k` at each k reported for a single town (PR-AUC, which
    has no k, is then left out)."""
    out = []
    for (rows_name, scope), info in facts[default].items():
        if rows_name != rows or info is None or (every_k and scope == "All towns"):
            continue
        for k in info["ks"] if every_k else [headline_k(info)]:
            for metric in HEADLINE:
                if every_k and metric == "pr_auc":
                    continue
                for rival in rivals:
                    line = {"scope": scope, "metric": metric, "k": "" if metric == "pr_auc" else k, "against": rival,
                            "k_meaning": info["ks"][k]}
                    for name in variants:
                        hit = lookup(table[table["variant"] == name], rows, scope, metric, k, "model", rival)
                        line[name] = "n/a" if hit is None else verdict(hit["low"], hit["high"])
                    line["changed"] = ", ".join(name for name in variants if name != default and line[name] != line[default])
                    out.append(line)
    return pd.DataFrame(out)


def tested_facts(frames: dict, labels: dict, default: str) -> list[dict]:
    """What each variant is actually tested on: onset rows and usual-high rows among the shared rows,
    and the exact value a random order would give for all-towns onset-row precision@3."""
    shared = common_rows(frames)
    out = []
    for name, frame in frames.items():
        mine = restrict(frame, shared)
        joined = mine.merge(rm.onset_rows(labels[name]), on=KEYS, how="left", validate="one_to_one")
        early = joined[joined["keep"].astype(bool)]
        by_week = early.groupby(["town_psgc", "origin"])["relevant"].agg(["sum", "size"])
        by_week = by_week[by_week["sum"] > 0]
        out.append({"onset_rows_tested": len(early), "usual_high_rows": int((mine["label_rule"] == "usual_high").sum()),
                    "random_exact": float((by_week["sum"].clip(upper=by_week["size"]) / by_week["size"]).mean())})
    return out


def every_k_section(table: pd.DataFrame, facts: dict, default: str, label: str, rivals: list[str] = RIVALS) -> list[str]:
    """The verdicts at every k of each town: what changes, and where the default is not "better"."""
    variants = list(facts)
    found = conclusions(table, facts, variants, default, every_k=True, rivals=rivals)
    changed = found[found["changed"] != ""]
    head = ["scope", "k", "k stands for", "metric", "model against"]
    cells = lambda r: [r["scope"], str(r["k"]), r["k_meaning"], r["metric"], r["against"]]
    out = [f"### Every k of each town [{label}]", "",
           f"{len(changed)} of {len(found)} comparisons change. PR-AUC has no k and is judged above.", ""]
    if len(changed):
        out += _markdown([*head, *variants], [[*cells(r), *[r[v] for v in variants]] for _, r in changed.iterrows()])
    weak = found[found[default] != "better"]
    if len(weak):
        out += [f"Where the default itself is not clearly better [{label}]:", ""]
        out += _markdown([*head, default], [[*cells(r), r[default]] for _, r in weak.iterrows()])
    same = conclusions(table, facts, variants, default, "usual-high rows only", every_k=True, rivals=rivals)
    out += [f"On usual-high rows only: {int((same['changed'] != '').sum())} of {len(same)} comparisons change.", ""]
    return out


def run_family(frames: dict, labels: dict, default: str, towns, methods: list[str], family: str, **kw):
    """Evaluates every variant on the shared rows. Each non-default variant also ranks with the
    default's model (column default_model), so "model minus default_model" is paired."""
    shared = common_rows(frames)
    base = restrict(frames[default], shared)[[*KEYS, "model"]].rename(columns={"model": "default_model"})
    tables, facts = [], {}
    for name, frame in frames.items():
        print(f"{family}: {name}", flush=True)
        mine = restrict(frame, shared)
        extra = []
        if name != default:
            mine = mine.merge(base, on=KEYS, how="left", validate="one_to_one")
            extra = ["default_model"]
        table, facts[name] = evaluate(mine, labels[name], towns, methods=[*methods, *extra], **kw)
        table.insert(0, "variant", name)
        table.insert(0, "family", family)
        tables.append(table)
    rows = [{**a, **b} for a, b in zip(variant_facts(frames, default, shared), tested_facts(frames, labels, default))]
    return pd.concat(tables, ignore_index=True), facts, rows


def family_report(title: str, table: pd.DataFrame, facts: dict, rows_facts: list[dict], default: str, label: str) -> list[str]:
    variants = list(facts)
    out = [f"## {title} [{label}]", ""]
    out += _markdown(
        ["variant", "rows ranked", "rows not shared by all", "positives on shared rows", "labels differing from default",
         "onset rows tested", "usual-high rows", "random, exact all-towns onset-row precision@3"],
        [[*[str(r[c]) for c in ("variant", "rows_ranked", "rows_not_shared", "positives_on_shared_rows", "labels_differing_from_default",
                                "onset_rows_tested", "usual_high_rows")], f"{r['random_exact']:.3f}"] for r in rows_facts],
    )
    counts = [r["onset_rows_tested"] for r in rows_facts], [r["usual_high_rows"] for r in rows_facts]
    differ = [name for name, values in zip(("onset rows", "usual-high rows"), counts) if len(set(values)) > 1]
    out += [("The tested " + " and ".join(differ) + " differ between these variants. " if differ else "The tested rows are the same in every variant. ")
            + "Ties are drawn by row position, so one row more or less gives different draws: random, which is all ties, "
            "can then move between variants although its expected value (last column) does not.", ""]
    found = conclusions(table, facts, variants, default)
    changed = found[found["changed"] != ""]
    out += [f"### Conclusions that change [{label}]", ""]
    if len(changed):
        out += _markdown(["scope", "metric", "k", "model against", *variants],
                         [[r["scope"], r["metric"], str(r["k"]), r["against"], *[r[v] for v in variants]] for _, r in changed.iterrows()])
    else:
        out += [f"None of the {len(found)} comparisons changes.", ""]
    same = conclusions(table, facts, variants, default, "usual-high rows only")
    out += [f"On usual-high rows only: {int((same['changed'] != '').sum())} of {len(same)} comparisons change.", ""]
    out += every_k_section(table, facts, default, label)
    for (rows_name, scope), info in facts[default].items():
        if rows_name != "all rows" or info is None:
            continue
        k = headline_k(info)
        out += [f"### {scope}, k = {k} [{label}]", ""]
        body = []
        for metric in HEADLINE:
            for method in ["model", *RIVALS]:
                cells = []
                for name in variants:
                    hit = lookup(table[table["variant"] == name], "all rows", scope, metric, k, method)
                    cells.append("n/a" if hit is None else _cell(hit))
                body.append([metric, method, *cells])
            cells = []
            for name in variants:
                hit = lookup(table[table["variant"] == name], "all rows", scope, metric, k, "model", "default_model")
                cells.append("-" if hit is None else _cell(hit))
            body.append([metric, "model minus default model", *cells])
        out += _markdown(["metric", "method", *variants], body)
    return out


def neighbour_variants(towns, registry) -> tuple[dict[str, Adjacency], list[list[str]]]:
    """The neighbour lists (default first) and a table describing them. Nothing is written."""
    geometries = load_boundaries([t.boundary_path() for t in towns], registry)
    overrides = read_overrides(paths.ADJACENCY_OVERRIDES, {b.psgc for b in registry})
    lists = {DEFAULT: load_adjacency(paths.ADJACENCY, registry)}
    for metres in TOLERANCES_M:
        lists[f"{metres:g} m"] = build_adjacency(geometries, tolerance_m={t.psgc: metres for t in towns}, overrides=overrides)
    body = []
    for name, adjacency in lists.items():
        pairs = [(r["psgc_a"], r["psgc_b"]) for r in adjacency.rows]
        within = [str(sum(town_of(a) == town_of(b) == t.psgc for a, b in pairs)) for t in towns]
        across = sum(town_of(a) != town_of(b) for a, b in pairs)
        alone = sum(not adjacency.neighbours(b.psgc) for b in registry)
        body.append([name, *within, str(across), str(alone)])
    return lists, body


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Reporting delay and neighbour distance sensitivity.")
    parser.add_argument("--cases", action="append", help="a weekly case file; repeat for several (default: the SYNTHETIC file)")
    parser.add_argument("--label", choices=["SYNTHETIC", "REAL"], default="SYNTHETIC")
    parser.add_argument("--mode", action="append")
    parser.add_argument("--delay", action="append", type=int, help="the default delay of each file")
    parser.add_argument("--town", action="append")
    args = parser.parse_args(argv)
    if args.label == "REAL" and not args.cases:
        sys.exit("--label REAL needs --cases with the real file")
    files = case_files(args.cases or [str(synthetic_case_file())], args.delay, args.town, args.mode)
    folder = output_dirs(args.label)[1]
    split = SplitSettings()
    towns = load_towns()
    registry = load_registry(paths.BARANGAYS, towns)

    # The main run's own predictions are the default (boosting is saved with them but not used here).
    base, base_labels, towns, _, run_facts = collect(files, args.label, split, folder / "eval")
    given = sorted(set(run_facts["delays"].values()))
    default_delay = f"delay {given[0]} (default)" if len(given) == 1 else "delays as given (default)"

    delay_frames, delay_labels = {}, {}
    for d in DELAYS:
        if given == [d]:
            delay_frames[default_delay], delay_labels[default_delay] = base, base_labels
            continue
        print(f"fitting: delay {d}", flush=True)
        ranked, labels, *_ = collect([replace(f, delay=d) for f in files], args.label, split, folder / "eval",
                                     fits=("model", "case_only", "weather_only"), boosting=False)
        delay_frames[f"delay {d}"], delay_labels[f"delay {d}"] = ranked, labels
    if default_delay not in delay_frames:
        delay_frames[default_delay], delay_labels[default_delay] = base, base_labels
    delay_table, delay_facts, delay_rows = run_family(delay_frames, delay_labels, default_delay, towns, DELAY_METHODS, "reporting delay")

    lists, neighbour_body = neighbour_variants(towns, registry)
    frames = {DEFAULT: base}
    for name, adjacency in lists.items():
        if name == DEFAULT:
            continue
        print(f"fitting: neighbours at {name}", flush=True)
        ranked = collect(files, args.label, split, folder / "eval", adjacency=adjacency, fits=("model",), boosting=False)[0]
        # only the model uses neighbours: the other methods keep the default run's scores
        keep = base.drop(columns=["model", "y"])
        frames[name] = ranked[[*KEYS, "model", "y"]].merge(keep, on=KEYS, how="inner", validate="one_to_one")
    near_table, near_facts, near_rows = run_family(frames, {n: base_labels for n in frames}, DEFAULT, towns, ADJACENCY_METHODS, "neighbour distance")

    table = pd.concat([delay_table, near_table], ignore_index=True)
    table.insert(0, "data_label", args.label)
    table.to_csv(folder / f"{args.label}_sensitivity.csv", index=False, lineterminator="\n")

    banner = "**SYNTHETIC data: made-up cases. These numbers show that the code runs; they are not findings. The generator spreads outbreaks to nearby barangays, so neighbour results are favourable by construction.**"
    out = [f"# {args.label} sensitivity", "", banner if args.label == "SYNTHETIC" else "", "",
           "## What counts as a changed conclusion", "",
           f"For each town and all towns, on {', '.join(HEADLINE)} (k = the town's capacity, otherwise 3) and against {', '.join(RIVALS)}: "
           "the model is *better* if the 95% interval of model minus rival is wholly above 0, *worse* if wholly below, otherwise *no difference*. "
           "A conclusion changes if a variant's verdict differs from the default's. This rule was fixed before the variants were run. "
           "The same rule applied to every k of each town was added after the first results.",
           "",
           "Each family is compared on the rows ranked under all of its variants, so its default numbers can differ slightly from the main report. "
           "Methods, tie rule, intervals and onset definitions are as in the main report. Variants are logistic regression only. "
           "*Model minus default model* pairs the two models on the same rows and resamples, judged by the variant's labels.",
           ""]
    out += family_report("Reporting delay", delay_table, delay_facts, delay_rows, default_delay, args.label)
    out += [f"## Neighbour lists [{args.label}]", ""]
    out += _markdown(["list", *[f"pairs within {t.name}" for t in towns], "pairs across towns", "barangays with no neighbour"], neighbour_body)
    out += family_report("Neighbour distance", near_table, near_facts, near_rows, DEFAULT, args.label)
    (folder / f"{args.label}_sensitivity.md").write_text("\n".join(out) + "\n", encoding="utf-8", newline="\n")
    print(f"Wrote {args.label}_sensitivity.md and {args.label}_sensitivity.csv in {folder.relative_to(paths.ROOT)}")


if __name__ == "__main__":
    main()
