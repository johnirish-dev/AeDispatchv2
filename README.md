# AeDispatch v2

Early-warning decision support for municipal dengue vector control in Daraga, Albay. A risk model trained on barangay-week case history ranks the barangays, and a Max Heap queue schedules inspections under the health office's limited capacity. An officer confirms every dispatch.

Work in progress. So far: the reusable parts of the first version (priority queue, ranking metrics, CSV reader, officer sign-in and page layout), the barangay registry, the barangay name mapping, the week calendar, and the case data format with its loader and SYNTHETIC test data.

## Layout

| Path | What |
|---|---|
| `src/` | TypeScript server (Node 20+, Express, SQLite) |
| `src/web/` | Officer pages: plain HTML, CSS and ES modules, no build step, no outside requests |
| `tests/` | TypeScript tests (Vitest) |
| `model/` | Python package for data loading, features, training and evaluation |
| `model/tests/` | Python tests (pytest) |
| `data/` | Public reference data (see "Data and licences") |
| `data/registry/` | Barangay registry, name aliases and week calendar, read by both Python and TypeScript |
| `tests/fixtures/shared/` | Test cases that Python and TypeScript must both pass |
| `data/synthetic/` | SYNTHETIC case data (made-up numbers) in the real format, for building and testing |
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

## Barangay registry and week calendar

`data/registry/barangays.csv` lists the 54 barangays of Daraga by 10-digit PSGC code, with centroid, area and population. It is built from the three source files in `data/`:

```
.venv\Scripts\python -m model.build_registry
```

The census workbook is not in the repository (it is large and covers the whole country). To rebuild, download it from the link in "Data and licences", check its SHA-256, and put it in `data/`. Without it the committed `barangays.csv` is used as is.

The build stops, listing every problem, if the sources disagree on any code or name, or if a population or area is missing. PSGC codes are kept as 10-digit text everywhere; a number would lose the leading zero.

- **Names.** Barangay names in imported files are matched to PSGC codes ignoring accents, letter case, spaces and punctuation (so `Banadero` and `Mi isi` match). Other spellings must be listed in `data/registry/barangay_aliases.csv` with their source. A name that matches nothing stops the import; it is never guessed.
- **Weeks.** `data/registry/week_calendar.csv` assigns every date from 2010-01-04 to 2030-12-29 to a week. **The calendar is PROVISIONAL:** weeks run Monday to Sunday and are labelled like ISO weeks (`2026-W45`) until the health office confirms its morbidity week definition. Python and TypeScript both look weeks up in this table, so a new definition only means rebuilding it.

## Case data

Weekly case counts are read by `model/cases.py` from a CSV file with one row per barangay and week (or per purok, when puroks are known):

```
week,barangay,purok,cases
2026-W45,Bañadero,,3
2026-W45,Sagpon,Purok 2,1
```

- `week` is a week label from the provisional week calendar. `barangay` is matched through the name table. `purok` is optional. `cases` is a whole number, 0 or more.
- Every load states whether the file is `REAL` or `SYNTHETIC`. An optional `data_label` column must agree with it.
- Every load states how missing rows are treated: **complete** (the default: every barangay needs a row for every week, and a missing row is an error) or **sparse** (a missing row means 0 cases). The mode is shown in the load summary.
- **Reporting delay:** a count for week t is treated as known from week t + delay. The default is 2 weeks and is **PROVISIONAL** until the health office confirms it.
- The load is all-or-nothing: any unknown barangay or week, bad count, duplicate row, or a purok row next to a barangay total for the same week stops it, listing every problem.

Real case files go in `data/private/`, which is never committed. Until they arrive, `data/synthetic/` holds SYNTHETIC data in the same format (see its README).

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
| Barangay area (`area_km2` in `data/registry/barangays.csv`) | The `area_crs` field (square metres, converted to km²) of `data/bgysubmuns-municity-500503000.0.01.json` from [faeldon/philippines-json-maps](https://github.com/faeldon/philippines-json-maps) (PSGC 3Q 2026), built from faeldon/philippines-psgc-shapefiles v1.0.1. | MIT |
| Barangay population (`population` in `data/registry/barangays.csv`, year 2020) | Philippine Statistics Authority, 2020 Census of Population and Housing, via OCHA Philippines on the Humanitarian Data Exchange ([data.humdata.org/dataset/2020-census-total-population-by-barangay_admin4](https://data.humdata.org/dataset/2020-census-total-population-by-barangay_admin4)). File `2020-census-total-popn-brgy_adm4_new-pcode.xlsx`, sheet "2020 CPH", column "2020 Census Popn", joined on "New 10 digit PSGC". Daraga total: 133,893. | CC BY |
| Barangay aliases (`data/registry/barangay_aliases.csv`) | Former names from the same census file, column "Bgy_Old names". | CC BY |
| Manrope font (`src/web/shared/fonts/manrope-latin-var.woff2`) | The Latin subset of Manrope, version 4.505. Copyright 2019 The Manrope Project Authors (https://github.com/googlefonts/manrope). | SIL Open Font License 1.1 (https://openfontlicense.org) |

Notes on the centroid file:

- Columns: `psgc,barangay,level,lat,lon` (54 rows).
- The PSGC codes have 9 digits because the source dataset stores PSGC codes as numbers, which drops the leading zero. They are padded to 10-digit text when loaded (`500503001` becomes `0500503001`). Daraga municipality is `0500503000`.

Source files (both downloaded 2026-12-01):

| File | In the repository | SHA-256 |
|---|---|---|
| `data/bgysubmuns-municity-500503000.0.01.json` | Yes. The boundary dataset was built on 2026-11-07 (from its manifest). | `ad4d9336820c3999c294a30eac5b9052935e6ebfab40ac2680099e33780e9fc8` |
| `data/2020-census-total-popn-brgy_adm4_new-pcode.xlsx` | No (git-ignored). Download: [data.humdata.org/dataset/2020-census-total-population-by-barangay_admin4](https://data.humdata.org/dataset/2020-census-total-population-by-barangay_admin4) | `f98dff5d5c6d87f5ed016954d362069508ac4f9e5316a9c1e8d84b4e004f49cc` |

Notes on area and population:

- The areas are the boundary dataset's own `area_crs` values, not recomputed from the simplified polygons. They may differ slightly from official land-area figures.
- The population is the 2020 census count. It is not projected to later years.

Real health office case data is not part of this repository.
