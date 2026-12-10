"""Backtest of the learned model against the other methods, on pooled walk-forward predictions.

    .venv\\Scripts\\python -m model.evaluate                      (the SYNTHETIC case file)
    .venv\\Scripts\\python -m model.evaluate --cases data/private/file.csv --label REAL

Reads local files only. Each fitted method is run once and its predictions are kept in
reports/eval/ (data/private/eval/ for REAL) under a hash of what the fit sees: the model's rows
(features and labels), the feature list, the fold settings, the fold and training code and the
library versions. So an interrupted run continues where it stopped, edits to metric or report code
reuse the saved predictions, and anything that changes a feature or a label refits. Writes <LABEL>_evaluation.md and <LABEL>_metrics.csv.
"""

from __future__ import annotations

import argparse
import hashlib
import platform
import sys
from dataclasses import asdict
from pathlib import Path

import numpy as np
import pandas as pd
import sklearn

from model import baselines, paths
from model import ranking_metrics as rm
from model.export import file_sha256, output_dirs
from model.spatial import Adjacency
from model.features import Settings
from model.registry import load_registry
from model.run_model import case_files, prepare, synthetic_case_file, town_delays
from model.splits import SplitSettings, usable_rows
from model.towns import Town
from model.train import run_walk_forward
from model.weather import StoredMunicipalWeather

METHODS = ["model", "model_town", "boosting", "case_only", "weather_only", "last_week", "upri", "se1_formula", "random"]
EXTRA_K = (4,)  # reported besides a town's capacity
UNKNOWN_CAPACITY_K = (3, 4, 5)  # for a town whose capacity is not set; not a real capacity
FIT_CODE = ["splits.py", "train.py"]  # with the rows themselves, everything a fitted prediction depends on
RIVALS = ["se1_formula", "last_week", "case_only", "model_town", "random"]


def town_ks(town: Town) -> dict[int, str]:
    """k -> what it stands for."""
    if town.barangays_inspected_per_week is None:
        return {k: "not a real capacity" for k in UNKNOWN_CAPACITY_K}
    capacity = town.barangays_inspected_per_week
    return {capacity: "capacity", **{k: "also reported" for k in EXTRA_K if k != capacity}}


def cache_key(rows: pd.DataFrame, features: list[str], split: SplitSettings, boosting: bool, code: dict[str, str] | None = None) -> str:
    """`code` maps a fitting file to its hash (read from disk when not given)."""
    code = code or {name: file_sha256(paths.ROOT / "model" / name) for name in FIT_CODE}
    h = hashlib.sha256()
    columns = ["psgc", "town_psgc", "origin", "y", "label_known", "label_rule", *features]
    h.update(pd.util.hash_pandas_object(rows[columns], index=False).to_numpy().tobytes())
    h.update(f"{columns}{asdict(split)}{boosting}{sorted(code.items())}".encode())
    h.update(f"{platform.python_version()}{np.__version__}{sklearn.__version__}".encode())
    return h.hexdigest()[:16]


def cached(folder: Path, name: str, make) -> pd.DataFrame:
    path = folder / name
    if path.exists():
        return pd.read_csv(path, dtype={"psgc": str, "town_psgc": str, "label_rule": str}, keep_default_na=False, na_values=[""])
    print(f"  running {name.split('_pred_')[0]} ...", flush=True)
    frame = make()
    part = path.with_suffix(".part")
    frame.to_csv(part, index=False, lineterminator="\n")
    part.replace(path)
    return frame


FITS = ("model", "model_town", "case_only", "weather_only")


def collect(files, label: str, split: SplitSettings, folder: Path, *, adjacency: Adjacency | None = None,
            fits=FITS, boosting: bool = True):
    """(rows ranked, with one score column per method; every labelled row; towns; calendar; facts).
    `fits` are the fitted methods to run; "model" is always one of them."""
    settings = Settings()
    dataset, data, towns, calendar = prepare(files, label, settings=settings, adjacency=adjacency)
    registry = load_registry(paths.BARANGAYS, towns)
    folder.mkdir(parents=True, exist_ok=True)
    rows = usable_rows(dataset.rows, split)

    def fitted(name: str, data_rows, features, boosting=False):
        def make():
            result = run_walk_forward(data_rows, features, split, boosting=boosting)
            if result.c_edge:
                print(f"    WARNING ({name}): C at an edge of its grid in {len(result.c_edge)} folds")
            return result.predictions

        return cached(folder, f"{label}_{name}_pred_{cache_key(data_rows, features, split, boosting)}.csv", make)

    main = fitted("model", rows, dataset.features, boosting=boosting)
    if not len(main):
        sys.exit("No fold could be run: too little data to evaluate.")
    others = {}
    if "model_town" in fits:
        with_town = prepare(files, label, settings=Settings(town_indicator=True), adjacency=adjacency)[0]
        others["model_town"] = fitted("model_town", usable_rows(with_town.rows, split), with_town.features)
    if "case_only" in fits:
        others["case_only"] = fitted("case_only", rows, baselines.CASE_ONLY_FEATURES)
    if "weather_only" in fits:
        others["weather_only"] = fitted("weather_only", rows, baselines.WEATHER_ONLY_FEATURES)

    ranked = main[main["y"].notna()].copy()
    ranked = ranked.rename(columns={"p_logistic": "model", "p_boosting": "boosting"})
    keys = ["psgc", "origin"]
    for name, frame in others.items():
        ranked = ranked.merge(frame[[*keys, "p_logistic"]].rename(columns={"p_logistic": name}), on=keys, how="left", validate="one_to_one")
    ranked = ranked.merge(rows[[*keys, "cases_latest"]].rename(columns={"cases_latest": "last_week"}), on=keys, how="left", validate="one_to_one")
    daily = {t: StoredMunicipalWeather(t).daily() for t in dataset.towns}
    upri = baselines.upri_scores(data, calendar)
    se1 = baselines.se1_scores(data, registry=registry, daily=daily, calendar=calendar)
    ranked = ranked.merge(upri.rename(columns={"score": "upri", "case": "upri_case"}), on=keys, how="left", validate="one_to_one")
    ranked = ranked.merge(se1.rename(columns={"score": "se1_formula"}), on=keys, how="left", validate="one_to_one")
    ranked["random"] = 0.0
    if not boosting:
        ranked = ranked.drop(columns="boosting")
    missing = [m for m in METHODS if m in ranked and ranked[m].isna().any()]
    if missing:
        raise RuntimeError(f"method(s) without a score for every ranked row: {missing}")
    ranked = ranked.sort_values(["origin", "psgc"], kind="stable").reset_index(drop=True)
    names = {t.psgc: t.name for t in towns}
    facts = {"upri": ranked["upri_case"].value_counts().to_dict(), "delays": {names[t]: n for t, n in town_delays(data, calendar).items()}}
    return ranked, rows[["psgc", "town_psgc", "origin", "y", "label_rule"]], towns, calendar, facts


def evaluate_scope(ranked: pd.DataFrame, labels: pd.DataFrame, scope: str, towns_in: list[Town], methods=METHODS,
                   *, draws: int = rm.TIE_DRAWS, resamples: int = rm.RESAMPLES) -> tuple[list[dict], dict]:
    """Metric rows (long format) for one set of ranked rows, and counts describing the set."""
    week_values = np.unique(ranked["origin"].to_numpy())
    g = rm.grouped(ranked, week_values)
    keys = rm.tie_keys(len(ranked), draws)
    counts = rm.week_counts(g.weeks, resamples)
    if len(towns_in) == 1:
        ks = town_ks(towns_in[0])
    else:
        shared = sorted(set().union(*(town_ks(t) for t in towns_in)))
        ks = {k: "all towns ranked separately at this k" for k in shared}
    evaluated = set(zip(ranked["psgc"], ranked["origin"].astype(int)))
    # censored by the longest window, so every window is judged on the same onsets
    onsets, censored = rm.find_onsets(labels[labels["psgc"].isin(set(ranked["psgc"]))], evaluated, rm.CENSOR_WEEKS)
    onset_week = np.searchsorted(week_values, np.array([o for _, o, _ in onsets], dtype=int))

    out: list[dict] = []
    samples: dict[tuple, dict[str, np.ndarray]] = {}
    points: dict[tuple, dict[str, float]] = {}

    starts = ranked.merge(rm.onset_rows(labels), on=["psgc", "origin"], how="left", validate="one_to_one")
    kept = starts["keep"].to_numpy(dtype=bool)
    early = starts[kept].assign(y=starts.loc[kept, "relevant"]).reset_index(drop=True)
    early_g = rm.grouped(early, week_values)
    early_keys = rm.tie_keys(len(early), draws)

    def add(metric: str, k, method: str, point: float, sample: np.ndarray | None):
        low, high = rm.interval(sample) if sample is not None else (np.nan, np.nan)
        out.append({"scope": scope, "metric": metric, "k": k, "k_meaning": ks.get(k, ""), "method": method, "against": "",
                    "value": point, "low": low, "high": high})
        if sample is not None:
            samples.setdefault((metric, k), {})[method] = sample
            points.setdefault((metric, k), {})[method] = point

    pair = list(zip(ranked["psgc"], ranked["origin"].astype(int)))
    for method in methods:
        exact = method == "random"  # every row ties: worked out exactly instead of drawn
        score = ranked[method].to_numpy(dtype=float)
        early_score = early[method].to_numpy(dtype=float)
        add("pr_auc", "", method, *(rm.random_pr_auc(g, counts) if exact else rm.pr_auc(score, g, keys, counts)))
        add("onset_rows_pr_auc", "", method, *(rm.random_pr_auc(early_g, counts) if exact else rm.pr_auc(early_score, early_g, early_keys, counts)))
        for k in ks:
            precision, ndcg = rm.random_precision_ndcg(g, k) if exact else rm.precision_ndcg(score, g, k, keys)
            add("precision_at_k", k, method, *rm.mean_with_interval(precision, g, counts))
            add("ndcg_at_k", k, method, *rm.mean_with_interval(ndcg, g, counts))
            precision, ndcg = rm.random_precision_ndcg(early_g, k) if exact else rm.precision_ndcg(early_score, early_g, k, early_keys)
            add("onset_rows_precision_at_k", k, method, *rm.mean_with_interval(precision, early_g, counts))
            add("onset_rows_ndcg_at_k", k, method, *rm.mean_with_interval(ndcg, early_g, counts))
            if not onsets:
                continue
            if exact:
                chance = dict(zip(pair, rm.random_in_top_k(g, k)))
            else:
                tops = [{pair[i] for i in np.flatnonzero(rm.ranks_in_group(score, key, g.group) <= k)} for key in keys]
            number = np.bincount(onset_week, minlength=g.weeks).astype(float)
            for window in (rm.LOOKBACK_WEEKS, *rm.LOOKBACK_ALSO):
                trimmed = [(code, onset, [w for w in weeks if w >= onset - window]) for code, onset, weeks in onsets]
                before, at, lead = rm.random_onset_results(chance, trimmed) if exact else rm.onset_results(tops, trimmed)
                caught = np.bincount(onset_week, weights=before.mean(axis=0), minlength=g.weeks)
                lead_sum = np.bincount(onset_week, weights=np.nansum(lead, axis=0) / len(before), minlength=g.weeks)
                with np.errstate(invalid="ignore", divide="ignore"):
                    add(f"onsets_caught_share_w{window}", k, method, float(caught.sum() / number.sum()), (counts @ caught) / (counts @ number))
                    add(f"mean_lead_weeks_w{window}", k, method, float(lead_sum.sum() / caught.sum()) if caught.sum() else np.nan,
                        (counts @ lead_sum) / (counts @ caught))
                add(f"onsets_caught_before_w{window}", k, method, float(before.sum(axis=1).mean()), None)
                add(f"onsets_first_in_onset_week_w{window}", k, method, float(at.sum(axis=1).mean()), None)
                add(f"onsets_missed_w{window}", k, method, float(len(onsets) - before.sum(axis=1).mean() - at.sum(axis=1).mean()), None)

    # paired differences, model minus another method, on the same resamples
    for (metric, k), by_method in samples.items():
        pairs = [("model", other) for other in by_method if other != "model" and "model" in by_method]
        if "random" in by_method:
            pairs += [(method, "random") for method in by_method if method not in ("model", "random")]
        for first, other in pairs:
            low, high = rm.interval(by_method[first] - by_method[other])
            out.append({"scope": scope, "metric": metric, "k": k, "k_meaning": ks.get(k, ""), "method": first, "against": other,
                        "value": points[(metric, k)][first] - points[(metric, k)][other], "low": low, "high": high})

    positives = np.bincount(g.group, weights=g.y)
    facts = {
        "rows": len(ranked), "positives": int(g.y.sum()), "base_rate": float(g.y.mean()), "weeks": g.weeks,
        "town_weeks": len(positives), "town_weeks_with_a_positive": int((positives > 0).sum()),
        "onsets": len(onsets), "censored_onsets": censored, "ks": ks,
        "onset_rows_relevant": int(early_g.y.sum()), "onset_rows_dropped": int((~kept).sum()),
        "onset_town_weeks": int((np.bincount(early_g.group, weights=early_g.y) > 0).sum()),
        "first_week": int(week_values[0]), "last_week": int(week_values[-1]),
    }
    return out, facts


def evaluate(ranked: pd.DataFrame, labels: pd.DataFrame, towns: list[Town], *, methods=METHODS, draws=rm.TIE_DRAWS, resamples=rm.RESAMPLES):
    """Every scope (each town, then all) on all rows and on usual-high rows only."""
    present = [t for t in towns if t.psgc in set(ranked["town_psgc"])]
    scopes = [(t.name, [t]) for t in present]
    if len(present) > 1:
        scopes.append(("All towns", present))
    table, facts = [], {}
    for rows_name, keep in (("all rows", ranked), ("usual-high rows only", ranked[ranked["label_rule"] == "usual_high"])):
        for name, towns_in in scopes:
            mine = keep[keep["town_psgc"].isin([t.psgc for t in towns_in])].reset_index(drop=True)
            if not len(mine) or mine["y"].sum() == 0:
                facts[(rows_name, name)] = None
                continue
            print(f"  metrics: {name}, {rows_name}", flush=True)
            these = labels[labels["label_rule"] == "usual_high"] if rows_name != "all rows" else labels
            out, info = evaluate_scope(mine, these, name, towns_in, methods, draws=draws, resamples=resamples)
            table += [{"rows": rows_name, **line} for line in out]
            facts[(rows_name, name)] = info
    return pd.DataFrame(table), facts


# ---- the report ------------------------------------------------------------------------------------

def _cell(line: pd.Series, digits: int = 3) -> str:
    if pd.isna(line["value"]):
        return "n/a"
    if pd.isna(line["low"]):
        return f"{line['value']:.1f}"
    return f"{line['value']:.{digits}f} ({line['low']:.{digits}f} to {line['high']:.{digits}f})"


def _markdown(header: list[str], body: list[list[str]]) -> list[str]:
    return ["| " + " | ".join(header) + " |", "|" + "---|" * len(header), *["| " + " | ".join(r) + " |" for r in body], ""]


def report(table: pd.DataFrame, facts: dict, run_facts: dict, label: str, calendar) -> str:
    banner = "**SYNTHETIC data: made-up cases. These numbers show that the code runs; they are not findings.**" if label == "SYNTHETIC" else ""
    out = [f"# {label} evaluation", "", banner, "", "## Methods", ""]
    out += [f"- **{name}:** {text}" for name, text in baselines.DEFINITIONS.items()]
    out += [
        "",
        "## Rules",
        "",
        "- **Reporting delay (weeks):** " + ", ".join(f"{town} {n}" for town, n in run_facts.get("delays", {}).items()) + ".",
        f"- **Pooled:** predictions from all walk-forward folds are pooled; fold metrics are not averaged. Every method ranks the same rows.",
        f"- **Ties:** equal scores are ordered at random, averaged over {rm.TIE_DRAWS} seeded draws, the same draws for every method. **Random** itself is not drawn: its values are the exact expectation of a random order (its PR-AUC treats a week drawn twice by the bootstrap as two sets of rows).",
        "- **Precision@k and NDCG@k:** positives are rows with label 1; per town and week, averaged over town-weeks with at least one positive. **PR-AUC:** average precision over all pooled rows (a random order gives about the base rate).",
        f"- **Intervals:** 95%, from {rm.RESAMPLES} seeded resamples of whole weeks. Neighbouring weeks are alike and labels overlap by a week, so the true uncertainty is probably wider.",
        "- **Differences:** model minus the other method on the same resamples. An interval wholly above 0 favours the model.",
        f"- **Onsets:** the first positive week of a run of positive weeks. *Caught before* = in the top k in one of the W weeks before it (not reaching back into the previous run), with W = {rm.LOOKBACK_WEEKS} as the main window and {', '.join(map(str, rm.LOOKBACK_ALSO))} also shown; *first in onset week* = in the top k only at the onset decision itself (which still looks 2 weeks ahead); *missed* = neither. Lead time counts only onsets caught before and cannot exceed W. The same onsets are used for every W: those without {rm.CENSOR_WEEKS} tested weeks behind them are censored and left out. A random order also catches many onsets, so every catch rate is shown beside random's.",
        f"- **Onset rows:** a second relevance that judges only the start of outbreaks. Relevant = the onset week and the {rm.ONSET_ROWS_BEFORE} weeks before it (not reaching into the previous run); the later weeks of a run are taken out of the ranking; everything else is not relevant. The stored label and the trained models are unchanged. (SE1's \"new outbreaks\" measure counted only the 2 weeks before a start, not the start week.)",
        f"- **UPRI detector, our adaptation of a city-level method:** {baselines.UPRI_CITATION}",
        f"  Recent mean = the latest {baselines.UPRI_RECENT_WEEKS} known weeks; long-term mean = the {baselines.UPRI_BASELINE_WEEKS} weeks ending {baselines.UPRI_GUARD_WEEKS} weeks before those. The page gives no exact offsets; this layout needs {baselines.UPRI_NEEDED_WEEKS} known weeks. Alarm on at a ratio of {baselines.UPRI_ON} or more, off below {baselines.UPRI_OFF}. While the alarm is on the long-term mean is frozen at its activation value; it is released after {baselines.UPRI_RELEASE_OFF_WEEKS} consecutive off weeks.",
        "  Our additions: an undefined ratio (long-term mean 0, which the page does not cover, or too little history) leaves the alarm off; barangays are ranked alarmed first, then by recent cases.",
        f"- **UPRI rows by case:** {run_facts.get('upri', {})}",
        "- **Weather-only:** all barangays of a town share the weather, so within a town and week it ties everywhere: its Precision@k and NDCG@k are random by construction. Only PR-AUC, which also compares weeks, can differ.",
        "",
    ]
    for (rows_name, scope), info in facts.items():
        out += [f"## {scope}, {rows_name}" + (f" [{label}]"), ""]
        if info is None:
            out += ["No positive rows to evaluate.", ""]
            continue
        out += [
            f"{info['rows']:,} rows, {info['positives']} positive (base rate {info['base_rate']:.4f}); test weeks "
            f"{calendar.weeks[info['first_week']].label} to {calendar.weeks[info['last_week']].label}; "
            f"{info['town_weeks_with_a_positive']} of {info['town_weeks']} town-weeks have a positive; "
            f"{info['onsets']} onsets evaluated, {info['censored_onsets']} censored. Onset rows: {info['onset_rows_relevant']} relevant, "
            f"in {info['onset_town_weeks']} town-weeks; {info['onset_rows_dropped']} continuation rows left out.", "",
        ]
        mine = table[(table["rows"] == rows_name) & (table["scope"] == scope)]
        values = mine[mine["against"] == ""]

        def get(frame, metric, k, method):
            hit = frame[(frame["metric"] == metric) & (frame["k"].astype(str) == str(k)) & (frame["method"] == method)]
            return _cell(hit.iloc[0]) if len(hit) else "n/a"

        def against(metric, k, method, other):
            hit = mine[(mine["metric"] == metric) & (mine["k"].astype(str) == str(k)) & (mine["method"] == method) & (mine["against"] == other)]
            return _cell(hit.iloc[0]) if len(hit) else "-"

        out += [f"### PR-AUC [{label}]", ""]
        out += _markdown(["method", "PR-AUC", "PR-AUC on onset rows"],
                         [[m, get(values, "pr_auc", "", m), get(values, "onset_rows_pr_auc", "", m)] for m in METHODS])
        for k, meaning in info["ks"].items():
            out += [f"### k = {k} ({meaning}) [{label}]", ""]
            names = ("precision_at_k", "ndcg_at_k", "onset_rows_precision_at_k", "onset_rows_ndcg_at_k")
            out += _markdown(["method", "Precision@k", "NDCG@k", "Precision@k, onset rows", "NDCG@k, onset rows"],
                             [[m, *[get(values, name, k, m) for name in names]] for m in METHODS])
            if not info["onsets"]:
                continue
            for window in (rm.LOOKBACK_WEEKS, *rm.LOOKBACK_ALSO):
                out += [f"Onsets, {window}-week look-back" + (" (main)" if window == rm.LOOKBACK_WEEKS else "") + f" [{label}]", ""]
                share = f"onsets_caught_share_w{window}"
                body = []
                for m in METHODS:
                    count = [get(values, f"{name}_w{window}", k, m) for name in ("onsets_caught_before", "onsets_first_in_onset_week", "onsets_missed")]
                    gap = against(share, k, m, "random")
                    body.append([m, *count, get(values, share, k, m), get(values, share, k, "random"), gap, get(values, f"mean_lead_weeks_w{window}", k, m)])
                out += _markdown(["method", "caught before", "first in onset week", "missed", "share caught before", "random's share", "method minus random", "mean lead (weeks)"], body)
        out += [f"### Model minus another method [{label}]", ""]
        wanted = [("pr_auc", ""), ("onset_rows_pr_auc", "")]
        for k in info["ks"]:
            wanted += [(name, k) for name in ("precision_at_k", "ndcg_at_k", "onset_rows_precision_at_k", "onset_rows_ndcg_at_k")]
            wanted += [(f"onsets_caught_share_w{w}", k) for w in (rm.LOOKBACK_WEEKS, *rm.LOOKBACK_ALSO)]
            wanted += [(f"mean_lead_weeks_w{rm.LOOKBACK_WEEKS}", k)]
        out += _markdown(["metric", "k", *[f"vs {m}" for m in RIVALS]],
                         [[metric, str(k), *[against(metric, k, "model", m) for m in RIVALS]] for metric, k in wanted])
    return "\n".join(out)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Backtest the model against the baselines.")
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
    ranked, labels, towns, calendar, run_facts = collect(files, args.label, SplitSettings(), folder / "eval")
    table, facts = evaluate(ranked, labels, towns)
    table.insert(0, "data_label", args.label)
    table.to_csv(folder / f"{args.label}_metrics.csv", index=False, lineterminator="\n")
    (folder / f"{args.label}_evaluation.md").write_text(report(table, facts, run_facts, args.label, calendar) + "\n", encoding="utf-8", newline="\n")
    print(f"Wrote {args.label}_evaluation.md and {args.label}_metrics.csv in {folder.relative_to(paths.ROOT)}")


if __name__ == "__main__":
    main()
