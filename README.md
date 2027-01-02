# AeDispatch v2

Early-warning decision support for municipal dengue vector control in towns of Albay (Daraga and the City of Legazpi so far). A risk model trained on barangay-week case history ranks the barangays. The officer app shows two kinds of recommendation: **Tier 1**, for any barangay that qualifies, and **Tier 2**, clusters (confirmed and possible) listed by priority with a Max Heap. BHWs act first; the officer decides whether the health office team visits a cluster, which it does only when necessary, mainly for the fogging eligibility inspection. The app assigns and caps no team visits. The officer passes the list on as a weekly report. The only input from the health office is the weekly case file. BHW and resident apps are optional.

Case data has been requested from both towns. The project works with whichever town's data arrives, and nothing assumes a particular town.

Work in progress. So far: the reusable parts of the first version (priority queue, ranking metrics, CSV reader, officer sign-in and page layout), the barangay registry, the barangay name mapping, the week calendar, the case data format with its loader, SYNTHETIC test data, the stored daily weather with its weekly values, the barangay neighbour table with Moran's I, and the risk model's training pipeline (run on SYNTHETIC data only).

## Layout

| Path | What |
|---|---|
| `src/` | TypeScript server (Node 20+, Express, SQLite) |
| `src/web/` | Officer pages: plain HTML, CSS and ES modules, no build step, no outside requests |
| `tests/` | TypeScript tests (Vitest) |
| `model/` | Python package for data loading, features, training and evaluation |
| `model/tests/` | Python tests (pytest) |
| `data/` | Public reference data (see "Data and licences") |
| `data/registry/` | Town list, barangay registry, name aliases and week calendar, read by both Python and TypeScript |
| `tests/fixtures/shared/` | Test cases that Python and TypeScript must both pass |
| `data/registry/` (neighbours) | `barangay_adjacency.csv` (who neighbours whom), `barangay_adjacency_overrides.csv` (manual changes, each with a reason) and `adjacency_check.md` (the list to check) |
| `data/weather/` | Daily weather downloaded once from Open-Meteo, with its manifest (see "Weather") |
| `data/basemap/` | Main roads, rivers and the coast from OpenStreetMap for the cluster map, with its manifest (see "Data and licences") |
| `data/models/` | The model file trained on SYNTHETIC data (no real model is ever committed) |
| `data/synthetic/` | SYNTHETIC case data (made-up numbers) in the real format, for building and testing |
| `data/private/` | Real health office data. Excluded by `.gitignore`, never committed |

## Setup

Node:

**Before real data arrives:** the project folder is synced by OneDrive, `data/private/` included. Real case files, the database (`DB_PATH`) and the backups (`BACKUP_DIR`) must be in folders outside OneDrive or any other synced folder. The app refuses to import REAL cases while the database or backup folder is inside OneDrive; other sync services are not detected.

```
npm ci
copy .env.example .env      (then set DB_PATH and BACKUP_DIR)
npm run officer -- add --username NAME --town Daraga     (asks for the password)
npm run model -- install data/models/SYNTHETIC_model.json
npm run dev
```

- **Internet** is needed once to install, then only for the weekly weather fetch (off until `WEATHER_FETCH=on`). The office side needs Node only, no Python.
- **Officer accounts:** one or more per town; each sees only their own town. Also `password`, `town` and `disable` (`npm run officer -- ...`).
- **Cases:** `npm run cases -- import FILE --username NAME` stores a weekly file for that officer's town (`check` shows what it would do). The SYNTHETIC file holds several towns; only the officer's rows are taken, so run it once per town.
- **Scores:** `npm run score -- --town NAME` scores the last case week plus the reporting delay, never past the current week, and prints the Tier 1 list, the confirmed and possible clusters by priority, and the highest ten. Scoring needs the weather of the 8 weeks before that week; without it nothing new is stored and the last scores stay. The app also scores on start and every few hours.
- **Weather:** `npm run weather -- status | urls | fetch`. With `WEATHER_FETCH=on` the app fetches the days after the last stored one when a finished week is missing, trying at most once a day. Stored days are never changed.
- **Missing rows:** by default a barangay-week without a row in a case file means 0 cases, with a warning that says how many were filled. A town can be set once to refuse such files: `npm run town -- missing-rows --town NAME --value error`.
- **Import screen:** the officer pages have Import Cases (a CSV of up to 10 MB). It shows what an import would do before it is made, and where stored counts would become 0 it lists those barangays and needs a tick-box.
- **Dashboard and Priority Queue:** the officer's own town only, with exact counts. The dashboard shows the last seven stored days of weather (rain and mean temperature), confirmed and possible clusters, and the Tier 1 list with new entries apart from those listed the week before; the queue ranks every scored barangay. Every barangay without a score is listed with the reason. While a week cannot be scored, the clusters are still shown from the case file and the older scores are marked with their week.
- **Sign-in protection:** five wrong passwords for a username pause sign-in for five minutes (twenty from one address), and each is logged. A new password ends that account's open sessions, which otherwise last 8 hours. The app listens on this computer only; another `HOST` is refused unless `BEHIND_HTTPS=on` says HTTPS is in front of it. Real data is not backed up into a OneDrive folder.
- **Statistics:** the officer's own town, worked out as on the province's posted charts: this year's cases by week as bars, last year's as a line, with an alert line (mean plus 1 SD) and an epidemic line (mean plus 2 SD) from up to five full earlier years, and a table of each barangay's yearly totals against its own lines with a status. This year so far is compared with full earlier years in the table, as the province does. The SD is the sample SD; as on the province's table, the whole-town row's SD is the barangays' SDs added together. Exact counts, nothing to copy or print. `GET /api/officer/statistics`.
- **Sign-in page:** two halves that fill the window. The dark green panel on the left holds the headline ("Early-Warning Dispatch for Municipal Dengue Vector Control"), the line "Act before the cases cluster.", three layered boxes drawn in the panel's colours (a ranked list, a week strip and a rising line, with no words or numbers, so they show no data) and this week's dates, Sunday to Saturday, from the computer's date with no week number. The white form on the right has the logo above it, an icon in each field, red borders and a message after a wrong password, and a ring while signing in. Nothing on the page names a town, because nobody is signed in yet. Below 900 px wide, or 1200 px for the boxes, the parts that do not fit are hidden.
- **Weekly Report:** the barangays on the current week's list in three groups (confirmed clusters, possible clusters, then those listed by the model alone), each with the cases in the two latest known weeks, its risk level and its puroks, the busiest first, each purok with its own count so the health workers know where to start. A count below the smallest count shown (3, or `MAP_MIN_SHOWN`), whether the barangay's or a purok's, is written as "fewer than 3". The officer copies or prints it in English. There is no "done" mark for now; it is to be filled in from the BHW app when that exists. The officer does not decide whether the workers go out. A cluster also records whether the health office team visits (on the barangay page). Copying and printing the report are off until its wording is approved (`strings.report.approved` in `strings.js`), . The barangay page shows the case data by week and purok, what raises or lowers the model's score, and the record, including confirmations made before the report replaced the decision page.
- **Search and Destroy notice:** for every barangay on the current list, in English or Filipino, to copy into the office's group chat or to print. It gives the date it is issued and asks for the work that week, names the barangay and where to search, carries no case counts, and, while `SHOW_SYNTHETIC_LABEL` in `src/web/shared/display.js` is true, is labelled when the data is SYNTHETIC (it is false now, by the owner's decision of 2026-12-16: the pages, the map and the notice no longer show the label; the database still records and checks SYNTHETIC or REAL). Nothing is sent by the app. Copying and printing can be switched off per language in `strings.js`, which marks the text as a draft; the Filipino wording still needs review by a native speaker.
- **Clusters by count:** `data/registry/barangay_puroks.csv` holds the number of puroks per barangay, empty until it is filled, each with its source. Where it is filled, a possible cluster is confirmed when its cases cannot all fit with no purok above 2 (7 cases in 3 puroks, for example), labelled "confirmed by count; purok not recorded". This holds with or without purok data in the case file. The barangay total alone never confirms a cluster: cases with no purok make it possible (3 or more), and a barangay whose number of puroks is not filled in stays possible. Runs stored before 2026-12-16 may still show the old "based on the barangay total" label.
- **One kind of data per database:** the first case import or model install sets REAL or SYNTHETIC. REAL cases are never scored with the SYNTHETIC model.
- **Model files:** the team retrains and delivers a file; `npm run model -- install FILE` checks it and puts it in use, `npm run model -- rollback` goes back to the one before. Risk levels change only then.
- **Backups:** the running app copies the database to `BACKUP_DIR` once a week and keeps the last 8; `npm run backup` makes one now. **To restore:** stop the app, delete the `-wal` and `-journal` files beside the database if there are any, copy the chosen backup over the database file, and start the app.
- **Server:** it listens on this computer only. Setting `HOST` for a server needs HTTPS in front of it.

Python (3.13):

```
py -3.13 -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

## Towns, barangay registry and week calendar

`data/registry/towns.csv` lists the towns the project knows: PSGC code, name, expected number of barangays and population (with their sources), the boundary file and its SHA-256, and a ceiling on health office team visits a week, **used by the replay evaluation only: the app assigns and caps no visits** (**Daraga: 5**, PROVISIONAL, from the Daraga health office's figure of at most one visit per working day, sometimes only 1; **City of Legazpi: 5**, assumed, not confirmed). Everything else reads this list.

| Town | PSGC | Barangays | Population (2020) |
|---|---|---|---|
| Daraga | `0500503000` | 54 | 133,893 |
| City of Legazpi | `0500506000` | 70 | 209,533 |

`data/registry/barangays.csv` lists every barangay of those towns by 10-digit PSGC code, with town, centroid, area and population:

```
.venv\Scripts\python -m model.build_registry
```

The census workbook is not in the repository (it is large and covers the whole country). To rebuild, download it from the link in "Data and licences", check its SHA-256, and put it in `data/`. Without it the committed `barangays.csv` is used as is.

The build checks each town separately and stops, listing every problem, if its boundary file and the census disagree on any code or name, or if its number of barangays or population differs from `towns.csv`. PSGC codes are kept as 10-digit text everywhere; a number would lose the leading zero.

**To add a town:** put its boundary file in `data/`, add a row to `towns.csv`, rebuild the registry and the neighbour table, and run `model.download_weather` to see whether its weather cells are already stored.

- **Names are matched within one town**, ignoring accents, letter case, spaces and punctuation (so `Banadero` and `Mi isi` match). Two towns can use the same barangay name (**Bagumbayan** and **San Roque** are in both), so a name is never matched across towns. Other spellings are listed in `data/registry/barangay_aliases.csv` with their source. Legazpi's official names look like `Bgy. 47 - Arimbay`, so `Arimbay`, `Bgy. 47` and `Barangay 47` are listed as forms derived from the official name. A name that matches nothing stops the import; it is never guessed.
- **Weeks.** `data/registry/week_calendar.csv` assigns every date from 2010-01-03 to 2030-12-28 to a week. **The calendar is PROVISIONAL:** weeks run Sunday to Saturday, so 2026-W39 ends on 3 October 2026 as on the provincial health office's posted charts. That week 1 is the first with at least four days of its year is an assumption: the charts do not settle it, and the office has confirmed neither. Python and TypeScript both look weeks up in this table, so a new definition only means rebuilding it, rebuilding the synthetic files and retraining. Case files already imported keep their week labels, which now stand for dates a week or a day away from before; import them again from a file made with this calendar.

## Case data

Weekly case counts are read by `model/cases.py` from a CSV file with one row per barangay and week (or per purok, when puroks are known):

```
week,municipality,barangay,purok,cases
2026-W45,Daraga,Bañadero,,3
2026-W45,Legazpi,Arimbay,,1
```

- `week` is a week label from the provisional week calendar. `barangay` is matched within its town. `purok` is optional; a purok name is at most 40 characters (letters, numbers, spaces and . , ' - ( ) / # &). Purok names are matched ignoring letter case and extra spaces only, so "Purok 1" and "1" are two puroks; the import check of the app points out names that look alike, and a registered purok count smaller than the names in use. `cases` is a whole number, 0 or more.
- **Town:** from the `municipality` column, or named when the file is loaded if it has no such column. With more than one town registered, a file that says neither is refused.
- **Coverage:** completeness is checked only for the towns the file covers. A town without data is **unknown, never zero**. Files for different towns can have different date ranges, modes and delays and are then combined.
- Every load states whether the file is `REAL` or `SYNTHETIC`. An optional `data_label` column must agree with it.
- Every load states how missing rows are treated: **complete** (the default: every barangay of each covered town needs a row for every week of that town's range, and a missing row is an error) or **sparse** (a missing row means 0 cases). The mode is shown in the load summary.
- **Reporting delay:** a count for week t is treated as known from week t + delay. The default is 2 weeks and is **PROVISIONAL** until the health office confirms it.
- The load is all-or-nothing: any unknown barangay or week, bad count, duplicate row, or a purok row next to a barangay total for the same week stops it, listing every problem.

Real case files go in `data/private/`, which is never committed. Until they arrive, `data/synthetic/` holds SYNTHETIC data in the same format (see its README).

## Neighbours and Moran's I

`data/registry/barangay_adjacency.csv` says which barangays are neighbours, across all towns and across town borders. It is built from the towns' boundary files:

```
.venv\Scripts\python -m model.build_adjacency
```

- **Rule:** two barangays are neighbours if their outlines are no further apart than their town's tolerance; touching at a single corner counts, and a gap under 0.5 m counts as touching. Each town's tolerance is **2 times its largest border-error estimate**, computed by the build and recorded in `towns.csv`: **Daraga 129.7 m, City of Legazpi 63.9 m**. A pair across a town border uses the larger of the two and is flagged for review. The tolerances are **PROVISIONAL** until a person has checked the list.
- **Why a tolerance:** the outlines are simplified. Compared with the true areas they are off by up to about 50 percent in the crowded centres, so a strict "touches" test misses neighbours. The border-error estimate is the difference between a barangay's simplified and true area divided by its perimeter; it is a rough estimate, not a measurement.
- **Town borders:** each town's outlines were simplified separately, so along the shared border they sometimes overlap or leave a gap. Those pairs have their own section in the review list.
- **Result:** 124 barangays, 349 neighbour pairs (138 inside Daraga, 185 inside Legazpi, 26 across the border), one connected area, 2 to 12 neighbours each.
- **Sensitivity:** Legazpi's small town-centre barangays depend much more on the tolerance than Daraga's (inside Legazpi: 180 pairs at 0 m, 197 at 100 m, 222 at 150 m; inside Daraga: 135, 137, 140).
- **Check it:** `data/registry/adjacency_check.md`. To change one pair, add a line to `barangay_adjacency_overrides.csv` (action `add` or `remove`, and a reason) and rebuild.
- **Neighbour features:** `model/spatial.py` has `neighbour_sum` and `neighbour_mean`. The model's features are built from them in a later stage, with the rule that only data known at the time is used.
- **Moran's I** (`model/moran.py`, written by hand with numpy, no PySAL): the global value says whether neighbouring barangays are more alike than chance would give; the local value marks High-High, Low-Low, High-Low and Low-High places. It can be run for one town (`Adjacency.restrict`). P-values come from 999 random permutations with a fixed seed. **The local test is run once per barangay, so about one in twenty looks significant by chance at the 0.05 level.** `cluster` has no multiple-testing correction; `q_value` and `stands_out` correct for testing every barangay at once (Benjamini-Hochberg, false discovery rate 0.05), and are what the app's map uses, with 9,999 permutations (with 999 the corrected test cannot pass for 54 to 70 barangays). A simulated value equal to the observed one counts as at least as extreme (ties). The app computes the same statistics in `src/algorithms/moran.ts`; `python -m model.shared_moran_fixture` writes the fixture both must match, using shared random draws (`rand=mulberry32(seed)`).
- **Synthetic data:** the synthetic outbreaks spread to nearby barangays by construction, so a spatial pattern in them shows only that the code runs.

## Cluster map

`/officer/map.html` (menu: Cluster Map) shows the officer's own town from the **stored scores only**, so a past week looks as it did when it was scored. Plain SVG, no map library, no outside requests; zoom and pan change the SVG viewBox, and bubbles keep their size on screen.

- **Bubbles** at each barangay's label point over faint outlines (the label point is shapely's representative point of the outline, always inside it, in `data/registry/barangay_label_points.csv` with its source, built by `python -m model.build_label_points`; the registry centroid is kept for everything else, because for Bgy. 52 - Matanag it lies outside its outline) (from the town's boundary file, MIT, attributed in `GET /api/officer/map/outlines`). A toggle shows **model risk** (four hues that also run from light to dark, with the word in the list and in each bubble's tooltip) or **recent cases** (cases per 1,000 over the two latest weeks, in bins: fewer than 3 cases; 3 or more; under 5 per 1,000; 5 or more per 1,000). Barangays so small that "under 5" would be one exact count are shown only as fewer than 3 or 3 or more, drawn as a hatched square so they do not read as a lower rate. The key draws every mark at the size the map uses. Confirmed clusters have a solid ring and possible clusters a dashed one, in both views.
- **No case count** is on the map, in its list or in `GET /api/officer/map`; only the bin. A test checks the fields.
- **Moran's I:** one sentence on how alike neighbouring barangays' recent case rates are. Local results are corrected for testing every barangay at once (Benjamini-Hochberg, 0.05, 9,999 permutations); only "high among high" (statistical hot spot, exploratory) and "high among low" (higher than its neighbours, exploratory) are marked, labelled "not a confirmed cluster", also inside the map graphic. The page says the marks describe the two latest weeks, not a forecast, that neighbours are this town only, and that rates from small populations vary a lot. It shows the boundary attribution and that the outlines are simplified. Arrow buttons move the map, and a faulty locations file hides only the markers (the panel says so; the counts stay). A replaced boundary, registry or label-points file is read again without a restart. The smallest count shown is 3, or the whole number in `MAP_MIN_SHOWN` (at least 3), and the case-rate texts use the numbers the server sends. The list beside the map says in words every level, cluster, bin and mark the map shows, so it stands in for a hidden data table (see the deviations log).
- **Purok panel:** choosing a barangay (map or list) opens a panel with its puroks, **exact** case counts for the two weeks that week's score used (read from the case files as loaded now), and the stored cluster status (confirmed in a purok, by count, by total, possible), with the cases that name no purok. This is the officer's own data, like the queue. `GET /api/officer/map/barangays/:psgc`.
- **Approximate purok locations (optional, empty):** `data/registry/purok_locations.csv` (`psgc,purok,lat,lon,source`), one point per purok, each with its source. Nothing has been created or downloaded. A point may have at most 4 decimals (about 11 m): it is a purok's rough centre, never a household. It must lie inside its barangay's outline or within the town's neighbour tolerance of it (the outlines are simplified); farther out, the file is refused and the message says how far outside the point is. A point accepted only by the tolerance, and a location whose name differs from a case-file purok only by spelling, are noted in the panel. A purok with a point gets a small marker labelled "approximate purok location" on the selected barangay, never a boundary, for officers only; a purok without a point appears only in the panel. A future source must carry its licence: OpenStreetMap data is ODbL and has to be credited.

## Risk model

```
.venv\Scripts\python -m model.run_model
```

Can take more than 10 minutes on the SYNTHETIC data and needs free memory (close other programs). It builds the rows, runs the walk-forward folds, prints fold sizes and positive counts per town, and writes `data/models/SYNTHETIC_model.json` plus tables in `reports/` (git-ignored). It prints a warning, and the model file records it, when the regularisation strength sits at an edge of its grid. **It reports no performance figures; evaluation is a later stage, and nothing learned from SYNTHETIC data is a finding.** With real data (`--cases data/private/<file>.csv --label REAL`) every output stays in `data/private/`. Separate files from two towns are given by repeating `--cases`, with `--delay` (and `--town` for a file without a `municipality` column) once per file, in order; each town's delay is recorded from the data. Read the tables in `reports/` with town and barangay codes as text (for example `dtype=str`), or the leading zero is lost.

- **One row** per barangay and decision week o (made at the end of week o). A value is used only if it was already known at o: case counts after their file's reporting delay (2 weeks by default), weather after 1 week.
- **Target:** the next 2 weeks. **Label (placeholder until the health offices give their outbreak thresholds):** at least 3 cases in those weeks and more than the barangay's own usual high (90th percentile of its earlier two-week totals). That usual high needs 52 weeks of history; while a barangay has less, the label is 3 or more cases in those two weeks (a setting that can be switched off). Each row records which rule labelled it. An alternative purok label needs purok rows for every barangay.
- **Features (12):** the barangay's latest cases and 4-week rate and its change; neighbours' 4-week rate (summed cases over summed population, only neighbours whose town has data); season; the town's rain and temperature over the last 4 and the 4 earlier known weeks; population and density. A row missing any of them is dropped. A town indicator can be switched on for comparison (off by default).
- **One model for every town with data.** Weather is the same for all barangays of a town, so it can shift risk but not change their order within a town; Daraga and Legazpi have identical weather.
- **Walk-forward folds:** training uses only rows whose label was already known. Defaults: at least 52 weeks of training and at least 50 positive training rows (a fold with fewer is skipped and recorded), refit every 4 weeks, nothing held back. All are settings, to be decided again when real data arrives.
- **Models:** L2 logistic regression with balanced class weights, its strength chosen inside the training window, calibrated on out-of-fold scores and folded into the coefficients; gradient boosting as a benchmark that stays in Python.
- **Model file:** feature order, scaling, coefficients, intercept, calibration, label and split settings, each town's delay and training window, input file hashes and library versions. Risk cut-offs are PROVISIONAL (see below). `tests/fixtures/shared/model_predict.json` and `model_features_case.json` are for checking the app's calculation against Python.
- **Scores:** barangays are ranked within their own town.

## Evaluation

```
.venv\Scripts\python -m model.evaluate
```

Pools the walk-forward predictions and compares the model with: itself plus a town indicator, gradient boosting, case-count-only, weather-only, last week's cases, an adaptation of a transmission-acceleration alarm, the SE1 fixed-weight score (case and weather data only) and a random order. It reports PR-AUC, Precision@k and NDCG@k (on the label, and again on outbreak onsets only), outbreak onsets caught or missed and lead time with look-backs of 4 weeks (main), 2 and 8, each beside a random order's catch rate, each town and all towns, on all rows and on rows labelled by the usual-high rule only, with 95% intervals from resampling whole weeks. Exact definitions are written at the top of the report it produces: `reports/SYNTHETIC_evaluation.md` (REAL runs write to `data/private/`). Ties are ordered at random and averaged over seeded draws. **Results on SYNTHETIC data show that the code runs; they are not findings.**

```
.venv\Scripts\python -m model.sensitivity
```

Repeats the comparison at reporting delays of 0, 1, 2 and 3 weeks and with neighbours rebuilt at 50 m and 150 m (in memory; the committed neighbour list is not changed), each on the rows ranked under every variant, and lists the conclusions that change (`reports/SYNTHETIC_sensitivity.md`). Fitted predictions are saved and reused until something that changes a feature, a label, the folds or the training changes; edits to metric or report code do not refit.

```
.venv\Scripts\python -m model.robustness
.venv\Scripts\python -m model.fairness
```

The first refits the model without the neighbour feature and without the weather features, and repeats the comparison on damaged case counts (10% of barangay-weeks lost; 70% of cases recorded), judged against the undamaged labels. The second splits each town's barangays into thirds by population and reports positives, places in the weekly top k, recall and outbreak onsets caught for each. Reports: `reports/SYNTHETIC_robustness.md` and `reports/SYNTHETIC_fairness.md`.

```
.venv\Scripts\python -m model.replay
npm run perf:heap
```

The first replays the test weeks under the two tiers. Tier 1: barangays at or above a probability cut-off (or with a confirmed or possible cluster), against baselines given the same number of recommendations. Tier 2: team visits to confirmed clusters (3 or more cases in a purok in the two latest known weeks, or confirmed by count where the barangay's number of puroks is registered; cases with no purok are never added to a purok and never confirm a cluster on the barangay total: where they could make up the difference the cluster is shown as possible and is not replayed) under a ceiling of 5, 3 or 1 a week, in model order and in case-count order. The ceiling exists in this replay only; the app assigns and caps no visits. Fixed numbers of visits a week are a secondary comparison. It is an indicator only (a recommendation or visit is assumed not to change later cases), and visits are simulated here; in the app the officer records status only, with no inspection form. Report: `reports/SYNTHETIC_replay.md`. The second times the Max Heap against sorting the whole list again at 54 to 42,010 barangays with made-up scores, and writes `reports/heap_performance.md`.

```
.venv\Scripts\python -m model.cutoffs
```

Sets the three boundaries between the risk levels Low, Moderate, Elevated and High, and compares ways of choosing them: multiples of the base rate (the PROVISIONAL default, written to the model file), precision targets, and workload. Tier 1 is Elevated or High, or an open Tier 2 cluster. In the report, each walk-forward fold takes its boundaries from earlier weeks only, and only from weeks whose outcome was already known. The model file's values come from the base rate of all the walk-forward test weeks with a known outcome (on the SYNTHETIC data, 1.3% over decision weeks 2020-W33 to 2026-W46), so they are for later weeks and the report does not measure them. It uses saved predictions and changes only `cut_offs` in the model file. Report: `reports/SYNTHETIC_cutoffs.md`. The values are to be chosen again on real data.

## Weather

Daily weather was downloaded **once**, on 2026-12-02 (three series, at Daraga points), from the Open-Meteo historical API and is stored in `data/weather/`. Evaluation reads only these stored files and never calls an outside service; in `model/` only `download_weather.py` uses the network, and the tests enforce it. The app reads the same files and keeps later days in its database: its weekly update (`src/services/weather/update.ts`, off unless `WEATHER_FETCH=on`) asks for the same cells, model and variables, and sends only coordinates, dates and variable names.

- **One weather model for the whole series:** ERA5 (`era5`), about 25 km resolution. It is a single consistent reanalysis from 1940 to the present; Open-Meteo's default "best match" combines several models and does not say when the mix changes. Daily values are in the **Asia/Manila** time zone, so days follow the local calendar.
- **Variables:** precipitation sum, and mean, minimum and maximum temperature at 2 m.
- **Stored series (all kept unchanged in `data/weather/raw/`):**
  - `main`: the population-weighted average of Daraga's 54 barangay centroids, 13.1308 N, 123.7031 E. Open-Meteo answered from the grid point 13.25 N, 123.75 E (elevation 114 m).
  - `north`: the northernmost centroid (Mi-isi). It falls in the same grid point as `main`, so its rain is identical and only its temperature differs (adjusted to the point's height, 405 m). Comparison only.
  - `south`: the southernmost centroid (Ibaugan). Open-Meteo answered from the grid point 13.0 N, 123.75 E (elevation 58 m).
- **Each town's series (the one the model uses):** the equal-weight average of the daily values of the **two ERA5 grid cells nearest the town's population-weighted centre**. Daily precipitation and mean temperature are averaged; the daily minimum and maximum temperature are the averages of the two cells' daily minimum and maximum. The method and each town's series are recorded in `data/weather/manifest.json` and checked every time the files are loaded.
- **Daraga and the City of Legazpi get the same two cells (13.25 N and 13.0 N at 123.75 E), so their weather is identical.** Weather cannot tell the two towns apart. Legazpi reuses the stored series, including their adjustment to the height of the Daraga points they were requested at. No weather was downloaded for Legazpi.
- **Why two cells:** Daraga's centre (13.13 N) lies almost midway between them, and the two differ by about 12 mm of rain a week, so one cell alone would misrepresent it.
- **Limits:** ERA5 is about 25 km, so one grid cell is wider than most of a town. `data/weather/comparison.md` shows how closely the stored series agree, but it does not show the true weather in each barangay, and averaging two cells is a simple compromise, not a measurement.
- **Coverage:** 2019-01-01 to 2026-11-26. The archive runs a few days behind real time, so the latest days are not available; the download stops at the last day with complete values.
- **Weekly values** (`model/weather.py`), from each town's series, for complete calendar weeks only: rain total, wet days, wettest day, mean temperature, lowest minimum, highest maximum, each also at lags of 1 to 8 weeks. Weather is the same for every barangay of a town. Wet days are counted on the averaged daily rain, so a town's wet-day count is not the average of the two cells' counts.
- **Settings:** a **wet day is 1 mm of precipitation or more** (`WET_DAY_MM`). Weather for week t is treated as known from week t + 1 (`WEATHER_AVAILABILITY_DELAY_WEEKS`), **PROVISIONAL**.
- **Display:** when weather is shown to officers it uses measurement symbols and "last 7 days" wording, never sun or cloud pictures, because observed values must not read as a forecast.

## Tests

```
npm test
.venv\Scripts\python -m pytest
```

## Conventions

- **Synthetic data is labelled.** Until real case data is available, the project uses synthetic data in the same format. Every synthetic or sample file and output is labelled SYNTHETIC. A chart or map that shows synthetic or sample data carries the SYNTHETIC label inside the graphic itself (for example a text label in a corner of the SVG), so a screenshot cannot be mistaken for real data.
- **Privacy (R.A. 10173).** Maps and views show aggregated barangay counts only, never individual locations, names or house-level points. The health officer's queue and barangay pages show exact counts (the office's own data). On the map, exports, shared notices and resident views, a count below a set minimum (default 3) is not shown as a number: it reads "fewer than 3" or only the risk level is shown.
- **Offline.** Pages load no scripts, styles, fonts, icons, images or map tiles from other servers.
- **Secrets** go in `.env`, never in the repository. `.env.example` lists the settings.

## Data and licences

| Item | Source | Licence |
|---|---|---|
| `data/daraga_barangay_centroids.csv` (the first centroid file; the registry now computes centroids the same way, and a test checks they are equal) | Area-weighted centroids of the medium-resolution barangay polygons in `bgysubmuns-municity-500503000.0.01.json` from [faeldon/philippines-json-maps](https://github.com/faeldon/philippines-json-maps) (PSGC 3Q 2026). | MIT |
| Barangay area and centroid (`data/registry/barangays.csv`) and the neighbour table (`data/registry/barangay_adjacency.csv`) | The `area_crs` field (square metres, converted to km²) and the outlines of `data/bgysubmuns-municity-500503000.0.01.json` and `data/bgysubmuns-municity-500506000.0.01.json` from [faeldon/philippines-json-maps](https://github.com/faeldon/philippines-json-maps) (PSGC 3Q 2026), built from faeldon/philippines-psgc-shapefiles v1.0.1. | MIT |
| Barangay population (`population` in `data/registry/barangays.csv`, year 2020) | Philippine Statistics Authority, 2020 Census of Population and Housing, via OCHA Philippines on the Humanitarian Data Exchange ([data.humdata.org/dataset/2020-census-total-population-by-barangay_admin4](https://data.humdata.org/dataset/2020-census-total-population-by-barangay_admin4)). File `2020-census-total-popn-brgy_adm4_new-pcode.xlsx`, sheet "2020 CPH", column "2020 Census Popn", joined on "New 10 digit PSGC". | CC BY |
| Expected population per town (`data/registry/towns.csv`; the expected barangay counts, 54 and 70, are confirmed separately and agree with the census workbook and boundary files) | Philippine Statistics Authority, 2020 Census press release for Region V, Table 5: City of Legazpi 209,533, Daraga (Locsin) 133,893 ([psa.gov.ph](https://psa.gov.ph/system/files/phcd/2022-12/8_Press%2520Release_2020%2520CPH_RSSO%2520V_signed.pdf)). | PSA public release |
| Barangay aliases (`data/registry/barangay_aliases.csv`) | Former names from the same census file, column "Bgy_Old names", and short forms derived from official names. | CC BY |
| Daily weather (`data/weather/`) | [Open-Meteo](https://open-meteo.com/) Historical Weather API, model ERA5, fetched 2026-12-02 (see "Weather"). Weather data by Open-Meteo.com, licensed under CC BY 4.0. Contains modified Copernicus Climate Change Service information (ERA5). Changes made: the daily values of two grid cells were averaged, and daily values were aggregated to weeks. | CC BY 4.0 |
| Manrope font (`src/web/shared/fonts/manrope-latin-var.woff2`) | The Latin subset of Manrope, version 4.505. Copyright 2019 The Manrope Project Authors (https://github.com/googlefonts/manrope). | SIL Open Font License 1.1 (https://openfontlicense.org) |

Notes on the centroid file:

- Columns: `psgc,barangay,level,lat,lon` (54 rows).
- The PSGC codes have 9 digits because the source dataset stores PSGC codes as numbers, which drops the leading zero. They are padded to 10-digit text when loaded (`500503001` becomes `0500503001`). Daraga municipality is `0500503000`.

Source files:

| File | In the repository | SHA-256 |
|---|---|---|
| `data/bgysubmuns-municity-500503000.0.01.json` | Yes. Downloaded 2026-12-01; the boundary dataset was built on 2026-11-07 (from its manifest). | `ad4d9336820c3999c294a30eac5b9052935e6ebfab40ac2680099e33780e9fc8` |
| `data/bgysubmuns-municity-500506000.0.01.json` | Yes. Downloaded 2026-12-03 from `latest/geojson/municities/medres/` of faeldon/philippines-json-maps at commit `680e32e`, the same release as the Daraga file. | `61e01852c61555d865fd962563059861c8f6fc1a75507fc37903358a95fb5211` |
| `data/basemap/` (`raw/`, `basemap.json`, `manifest.json`) | Yes. Downloaded once, 2026-12-15, from the public Overpass service (OpenStreetMap), for the bounding box of the two towns only; the exact queries, the OpenStreetMap data time and the SHA-256 of every file are in `manifest.json`. **Licence: ODbL 1.0; credit: © OpenStreetMap contributors**, shown on the map page. `python -m model.build_basemap` rebuilds `basemap.json` from the raw files with no network: roads (motorway, trunk, primary, secondary), rivers, canals and the coastline, simplified to about 8 m; tertiary roads, streams and all names are left out, and the coastline is a line only. The map draws them under the outlines for orientation, never as data. |
| `data/2020-census-total-popn-brgy_adm4_new-pcode.xlsx` | No (git-ignored). Downloaded 2026-12-01. Download: [data.humdata.org/dataset/2020-census-total-population-by-barangay_admin4](https://data.humdata.org/dataset/2020-census-total-population-by-barangay_admin4) | `f98dff5d5c6d87f5ed016954d362069508ac4f9e5316a9c1e8d84b4e004f49cc` |

Open-Meteo's free service is for **non-commercial use only**. This project is for a thesis. A commercial deployment would need a paid Open-Meteo plan or another weather source.

Notes on area and population:

- The areas are the boundary dataset's own `area_crs` values, not recomputed from the simplified polygons. They may differ slightly from official land-area figures.
- The population is the 2020 census count. It is not projected to later years.

Real health office case data is not part of this repository.
