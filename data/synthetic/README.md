# SYNTHETIC data

Everything in this folder is **SYNTHETIC: made-up numbers**. It is not any town's dengue case history and must never be presented as real.

`SYNTHETIC_weekly_cases_2019-W01_to_2026-W48.csv` holds weekly case counts for the 124 barangays of Daraga and the City of Legazpi from 2019-W01 to 2026-W48, in the same format as real case files, with a `municipality` column. The barangay names are real public names; the counts and the purok names are invented. Every row carries `data_label` = `SYNTHETIC`.

It was made by `model/synthetic.py` with a fixed seed:

```
.venv\Scripts\python -m model.synthetic --until 2026-W48
```

The counts come from a population-based baseline, a yearly seasonal curve, a random strength for each year, and a few outbreaks a year that spread to nearby barangays. All of these settings are invented (see `SETTINGS` in `model/synthetic.py`); none is estimated from data.

Because the outbreaks are made to spread between neighbouring barangays, features based on neighbours will look useful on this data by construction. Results on synthetic data show that the code works, not that the method works.

## The demo outbreak

`SYNTHETIC_DEMO_outbreak_2019-W01_to_2026-W47.csv` is the same made-up history plus one made-up outbreak in each town, starting in the most populous barangay at 2026-W38 and reaching its neighbours one shared border per week, so the cluster map shows it spreading when the week is moved. Its puroks are numbered 1, 2, 3 and are not any town's real puroks. It ends at 2026-W47. The stored weather reaches only the decision week 2026-W47; later weeks need the weather fetch. Made by `model/synthetic_demo.py`:

```
.venv\Scripts\python -m model.synthetic_demo
```
