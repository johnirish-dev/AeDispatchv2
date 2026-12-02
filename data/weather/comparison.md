# Weather agreement across Daraga

Source: Open-Meteo Historical Weather API, model `era5`, time zone Asia/Manila, fetched 2026-12-02T09:56:44Z.
Days: 2019-01-01 to 2026-11-26. A wet day is 1 mm or more. Weather data by Open-Meteo.com (https://open-meteo.com/), licensed under CC BY 4.0. Contains modified Copernicus Climate Change Service information (ERA5). Changes made: the daily values of two grid cells were averaged, and daily values were aggregated to weeks.

## Daraga's municipal series (the one the model uses)

Equal-weight average of the daily values of the two ERA5 grid cells on either side of the population-weighted centre: series main (13.25 N, 123.75 E) and series south (13.0 N, 123.75 E). Daily precipitation and mean temperature are averaged; the daily minimum and maximum temperature are the averages of the two cells' daily minimum and maximum. Both raw series are kept unchanged.

## The places and the grid points Open-Meteo used

| Series | Role | Requested (lat, lon) | Grid point returned (lat, lon) | Elevation (m) |
|---|---|---|---|---|
| main: population-weighted average of the 54 barangay centroids | model input (used by the model) | 13.1308, 123.7031 | 13.25, 123.75 | 114.0 |
| north: northernmost centroid: Mi-isi (0500503038) | comparison only | 13.2114, 123.6919 | 13.25, 123.75 | 405.0 |
| south: southernmost centroid: Ibaugan (0500503021) | comparison only | 13.0214, 123.6335 | 13.0, 123.75 | 58.0 |

The three places fall in 2 different grid point(s).

## main compared with south (different grid points; elevations 114 m and 58 m)

Daily values:

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| rain (mm) | 2887 | 0.926 | 2.386 | 53.60 | 8.1% |
| mean temperature (C) | 2887 | 0.988 | 0.270 | 0.90 | 9.3% |
| minimum temperature (C) | 2887 | 0.949 | 0.886 | 2.40 | 0.1% |
| maximum temperature (C) | 2887 | 0.974 | 0.644 | 2.80 | 3.9% |

Weekly values (complete weeks):

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| weekly rain total (mm) | 411 | 0.934 | 11.724 | 88.40 | 0.2% |
| wet days per week | 411 | 0.874 | 0.737 | 4.00 | 50.9% |
| weekly mean temperature (C) | 411 | 0.993 | 0.249 | 0.66 | 1.2% |

## main compared with north (same grid point; elevations 114 m and 405 m)

Daily values:

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| rain (mm) | 2887 | 1.000 | 0.000 | 0.00 | 100.0% |
| mean temperature (C) | 2887 | 1.000 | 1.892 | 1.90 | 0.0% |
| minimum temperature (C) | 2887 | 1.000 | 1.890 | 1.90 | 0.0% |
| maximum temperature (C) | 2887 | 1.000 | 1.894 | 1.90 | 0.0% |

Weekly values (complete weeks):

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| weekly rain total (mm) | 411 | 1.000 | 0.000 | 0.00 | 100.0% |
| wet days per week | 411 | 1.000 | 0.000 | 0.00 | 100.0% |
| weekly mean temperature (C) | 411 | 1.000 | 1.892 | 1.90 | 0.0% |

## north compared with south (different grid points; elevations 405 m and 58 m)

Daily values:

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| rain (mm) | 2887 | 0.926 | 2.386 | 53.60 | 8.1% |
| mean temperature (C) | 2887 | 0.988 | 2.094 | 2.80 | 0.0% |
| minimum temperature (C) | 2887 | 0.948 | 2.776 | 4.20 | 0.0% |
| maximum temperature (C) | 2887 | 0.974 | 1.304 | 2.80 | 0.4% |

Weekly values (complete weeks):

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| weekly rain total (mm) | 411 | 0.934 | 11.724 | 88.40 | 0.2% |
| wet days per week | 411 | 0.874 | 0.737 | 4.00 | 50.9% |
| weekly mean temperature (C) | 411 | 0.993 | 2.093 | 2.54 | 0.0% |

## municipal compared with main (the municipal series is the average of main and south)

Daily values:

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| rain (mm) | 2887 | 0.982 | 1.193 | 26.80 | 8.1% |
| mean temperature (C) | 2887 | 0.997 | 0.135 | 0.45 | 9.3% |
| minimum temperature (C) | 2887 | 0.988 | 0.443 | 1.20 | 0.1% |
| maximum temperature (C) | 2887 | 0.995 | 0.322 | 1.40 | 3.9% |

Weekly values (complete weeks):

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| weekly rain total (mm) | 411 | 0.983 | 5.862 | 44.20 | 0.2% |
| wet days per week | 411 | 0.951 | 0.307 | 3.00 | 74.0% |
| weekly mean temperature (C) | 411 | 0.998 | 0.124 | 0.33 | 1.2% |

## municipal compared with south (the municipal series is the average of main and south)

Daily values:

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| rain (mm) | 2887 | 0.981 | 1.193 | 26.80 | 8.1% |
| mean temperature (C) | 2887 | 0.996 | 0.135 | 0.45 | 9.3% |
| minimum temperature (C) | 2887 | 0.986 | 0.443 | 1.20 | 0.1% |
| maximum temperature (C) | 2887 | 0.992 | 0.322 | 1.40 | 3.9% |

Weekly values (complete weeks):

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| weekly rain total (mm) | 411 | 0.983 | 5.862 | 44.20 | 0.2% |
| wet days per week | 411 | 0.938 | 0.445 | 4.00 | 64.7% |
| weekly mean temperature (C) | 411 | 0.998 | 0.124 | 0.33 | 1.2% |

## municipal compared with north (the municipal series is the average of main and south)

Daily values:

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| rain (mm) | 2887 | 0.982 | 1.193 | 26.80 | 8.1% |
| mean temperature (C) | 2887 | 0.997 | 1.993 | 2.35 | 0.0% |
| minimum temperature (C) | 2887 | 0.988 | 2.333 | 3.00 | 0.0% |
| maximum temperature (C) | 2887 | 0.995 | 1.596 | 2.35 | 0.0% |

Weekly values (complete weeks):

| Variable | Values compared | Correlation | Mean abs. difference | Largest difference | Identical values |
|---|---|---|---|---|---|
| weekly rain total (mm) | 411 | 0.983 | 5.862 | 44.20 | 0.2% |
| wet days per week | 411 | 0.951 | 0.307 | 3.00 | 74.0% |
| weekly mean temperature (C) | 411 | 0.998 | 1.992 | 2.22 | 0.0% |

## How to read this

- The grid is about 25 km; Daraga's barangay centroids span 22 km north to south. Two places in the same grid point get the same rain, which says only that this grid cannot separate them.
- Temperature is the exception: two places in the same grid point differ by a near-constant offset (about 1.9 C between main and north) while their week-to-week pattern is identical (correlation 1.000). This looks like a height adjustment: the heights differ by 291 m, and 291 m at the usual 6.5 C per km is about 1.9 C. That is an inference; the documentation read for this stage does not describe such an adjustment.
- Where two places fall in different grid points, the correlation and differences above show how much the weather differs between neighbouring cells. High weekly agreement supports using one municipal series; it is not independent evidence about the true weather in each barangay.
- The model uses the municipal series, the average of `main` and `south`, because Daraga's population-weighted centre (13.13 N) lies almost midway between those two grid cells and neither cell alone represents it.
- The municipal series differs from each of its two cells by exactly half the difference between them (for example 5.9 mm of weekly rain, half of 11.7 mm), by construction.
- Wet days are counted on the averaged daily rain. A day with 1.6 mm in one cell and 0.0 mm in the other averages 0.8 mm and is not a wet day, so the municipal wet-day count is not the average of the two cells' counts.
- Limits: ERA5 is about 25 km, so one grid cell is wider than most of Daraga, and none of these comparisons shows the true weather in each barangay. Averaging two cells is a simple compromise, not a measurement.
