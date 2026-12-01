# AeDispatch v2

Early-warning decision support for municipal dengue vector control in Daraga, Albay. A risk model trained on barangay-week case history ranks the barangays, and a Max Heap queue schedules inspections under the health office's limited capacity. An officer confirms every dispatch.

Work in progress. This first version holds the project skeleton only: the reusable parts of the first version (priority queue, ranking metrics, CSV reader, officer sign-in and page layout) and an empty Python package for the model.

## Layout

| Path | What |
|---|---|
| `src/` | TypeScript server (Node 20+, Express, SQLite) |
| `src/web/` | Officer pages: plain HTML, CSS and ES modules, no build step, no outside requests |
| `tests/` | TypeScript tests (Vitest) |
| `model/` | Python package for data loading, features, training and evaluation |
| `model/tests/` | Python tests (pytest) |
| `data/` | Public reference data (see "Data and licences") |
| `data/private/` | Real health office data. Excluded by `.gitignore`, never committed |

## Setup

Node:

```
npm ci
copy .env.example .env      (then fill in OFFICER_USERNAME and OFFICER_PASSWORD)
npm run dev
```

Python (3.13):

```
py -3.13 -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

## Tests

```
npm test
.venv\Scripts\python -m pytest
```

## Conventions

- **Synthetic data is labelled.** Until real case data is available, the project uses synthetic data in the same format. Every synthetic or sample file and output is labelled SYNTHETIC. A chart or map that shows synthetic or sample data carries the SYNTHETIC label inside the graphic itself (for example a text label in a corner of the SVG), so a screenshot cannot be mistaken for real data.
- **Privacy (R.A. 10173).** Maps and views show aggregated barangay counts only, never individual locations, names or house-level points. Counts below a set minimum (default 3) are shown as a risk level, not a number.
- **Offline.** Pages load no scripts, styles, fonts, icons, images or map tiles from other servers.
- **Secrets** go in `.env`, never in the repository. `.env.example` lists the settings.

## Data and licences

| Item | Source | Licence |
|---|---|---|
| `data/daraga_barangay_centroids.csv` | Area-weighted centroids of the medium-resolution barangay polygons in `bgysubmuns-municity-500503000.0.01.json` from [faeldon/philippines-json-maps](https://github.com/faeldon/philippines-json-maps) (PSGC 3Q 2026). | MIT |
| Manrope font (`src/web/shared/fonts/manrope-latin-var.woff2`) | The Latin subset of Manrope, version 4.505. Copyright 2019 The Manrope Project Authors (https://github.com/googlefonts/manrope). | SIL Open Font License 1.1 (https://openfontlicense.org) |

Notes on the centroid file:

- Columns: `psgc,barangay,level,lat,lon` (54 rows).
- The PSGC codes have 9 digits because the source dataset stores PSGC codes as numbers, which drops the leading zero. They are padded to 10-digit text when loaded (`500503001` becomes `0500503001`). Daraga municipality is `0500503000`.

Real health office case data is not part of this repository.
