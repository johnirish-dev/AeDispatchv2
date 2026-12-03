# Barangay neighbours: please check this list

Neighbours are worked out from the simplified barangay outlines in each town's boundary file (see `towns.csv`). Two barangays are neighbours if their outlines are no further apart than their town's tolerance, which is **2 times the town's largest border-error estimate** (touching at a single corner counts; a gap under 0.5 m counts as touching). A pair across a town border uses the **larger** of the two. The tolerances are **PROVISIONAL** until this list has been checked. To change a single pair, add a line to `barangay_adjacency_overrides.csv` (action add or remove, with a reason) and rebuild.

## Summary

- Barangays: 124. Neighbour pairs: 349, of which 26 cross a town border.
- Neighbours per barangay: 2 to 12. Barangays with no neighbour: 0. Connected groups: 1 (sizes [124]).
- Overrides applied: 0.

| Town | Barangays | Pairs inside the town | Share an edge | Corner only | Short gap | Overlapping |
|---|---|---|---|---|---|---|
| Daraga | 54 | 138 | 127 | 8 | 3 | 0 |
| City of Legazpi | 70 | 185 | 168 | 12 | 5 | 0 |
| Across borders | | 26 | 12 | 5 | 3 | 6 |

## Tolerance of each town

| Town | Largest border-error estimate (m) | Tolerance used (m) |
|---|---|---|
| Daraga | 64.9 | 129.7 |
| City of Legazpi | 31.9 | 63.9 |
| Across borders | | 129.7 (the larger) |

## Why a tolerance is needed

The outlines are simplified. For each town, the table compares each simplified area with the true area, and divides the difference by the perimeter as a rough size of how far a border moved. This is an estimate, not a measurement.

| Town | Corner points per outline | Simplified area, share of true | Within 5 percent | Border moved: median / 90th percentile / largest (m) |
|---|---|---|---|---|
| Daraga | 7 | 61% to 140% | 67% | 10 / 34 / 65 |
| City of Legazpi | 9 | 49% to 125% | 64% | 5 / 15 / 32 |

## How many pairs at other tolerances

| Tolerance (m) | Daraga | City of Legazpi | Across borders |
|---|---|---|---|
| 0 | 135 | 180 | 23 |
| 25 | 135 | 180 | 23 |
| 50 | 135 | 183 | 25 |
| 100 | 137 | 197 | 26 |
| 150 | 140 | 222 | 28 |
| 250 | 149 | 264 | 28 |

## Pairs across a town border

Each town's outlines were simplified separately, so along a shared border they can overlap or leave a gap. **Every pair here is flagged: please check these first.**

| Barangay | Barangay | How they meet |
|---|---|---|
| Alcala, Daraga | Bgy. 54 - Mabinit, City of Legazpi | share an edge |
| Alcala, Daraga | Bgy. 44 - Pawa, City of Legazpi | share an edge |
| Anislag, Daraga | Bgy. 65 - Imalnod, City of Legazpi | outlines overlap |
| Bagumbayan, Daraga | Bgy. 2 - Em's Barrio South, City of Legazpi | outlines overlap |
| Bagumbayan, Daraga | Bgy. 55 - Estanza, City of Legazpi | outlines overlap |
| Gabawan, Daraga | Bgy. 55 - Estanza, City of Legazpi | outlines overlap |
| Gabawan, Daraga | Bgy. 63 - Mariawa, City of Legazpi | share an edge |
| Kilicao, Daraga | Bgy. 41 - Bogtong, City of Legazpi | corner only |
| Kilicao, Daraga | Bgy. 44 - Pawa, City of Legazpi | share an edge |
| Kiwalo, Daraga | Bgy. 2 - Em's Barrio South, City of Legazpi | gap of 98 m |
| Kiwalo, Daraga | Bgy. 55 - Estanza, City of Legazpi | outlines overlap |
| Maroroy, Daraga | Bgy. 1 - Em's Barrio, City of Legazpi | gap of 49.3 m |
| Matnog, Daraga | Bgy. 54 - Mabinit, City of Legazpi | share an edge |
| Mayon, Daraga | Bgy. 66 - Banquerohan, City of Legazpi | corner only |
| Mayon, Daraga | Bgy. 65 - Imalnod, City of Legazpi | share an edge |
| Mi-isi, Daraga | Bgy. 54 - Mabinit, City of Legazpi | share an edge |
| Mi-isi, Daraga | Bgy. 50 - Padang, City of Legazpi | share an edge |
| Sagpon, Daraga | Bgy. 1 - Em's Barrio, City of Legazpi | gap of 49.3 m |
| Sagpon, Daraga | Bgy. 2 - Em's Barrio South, City of Legazpi | share an edge |
| Tagas, Daraga | Bgy. 41 - Bogtong, City of Legazpi | share an edge |
| Tagas, Daraga | Bgy. 40 - Cruzada, City of Legazpi | corner only |
| Talahib, Daraga | Bgy. 65 - Imalnod, City of Legazpi | share an edge |
| Talahib, Daraga | Bgy. 63 - Mariawa, City of Legazpi | outlines overlap |
| Villahermosa, Daraga | Bgy. 66 - Banquerohan, City of Legazpi | share an edge |
| Villahermosa, Daraga | Bgy. 67 - Bariis, City of Legazpi | corner only |
| Villahermosa, Daraga | Bgy. 65 - Imalnod, City of Legazpi | corner only |

Across borders, left out between 129.7 m and 389.1 m apart: Maroroy, Daraga - Bgy. 40 - Cruzada, City of Legazpi (137 m); Sagpon, Daraga - Bgy. 40 - Cruzada, City of Legazpi (139 m); Tagas, Daraga - Bgy. 44 - Pawa, City of Legazpi (269 m); Tagas, Daraga - Bgy. 1 - Em's Barrio, City of Legazpi (273 m); Kiwalo, Daraga - Bgy. 6 - Bañadero Pob., City of Legazpi (287 m); Bagumbayan, Daraga - Bgy. 6 - Bañadero Pob., City of Legazpi (294 m); Sagpon, Daraga - Bgy. 55 - Estanza, City of Legazpi (317 m); Maroroy, Daraga - Bgy. 41 - Bogtong, City of Legazpi (376 m).

Largest overlap: 58,589 square metres (Gabawan, Daraga and Bgy. 55 - Estanza, City of Legazpi).

## Pairs to check inside Daraga

**Accepted although the outlines do not touch (3)**

| Barangay | Barangay | Gap (m) |
|---|---|---|
| Kimantong, Daraga | Market Area Pob., Daraga | 87.7 |
| Market Area Pob., Daraga | Sipi, Daraga | 101.5 |
| San Roque, Daraga | Sipi, Daraga | 52.2 |

**Left out, between 129.7 m and 389.1 m apart (25)**

| Barangay | Barangay | Gap (m) |
|---|---|---|
| Bagumbayan, Daraga | Kimantong, Daraga | 139 |
| Balinad, Daraga | San Roque, Daraga | 149 |
| Ilawod Area Pob., Daraga | Maroroy, Daraga | 170 |
| Maroroy, Daraga | San Roque, Daraga | 181 |
| Binitayan, Daraga | Market Area Pob., Daraga | 183 |
| Kimantong, Daraga | Kiwalo, Daraga | 190 |
| Balinad, Daraga | Sipi, Daraga | 212 |
| Bañag, Daraga | Kilicao, Daraga | 225 |
| Sagpon, Daraga | Tagas, Daraga | 230 |
| Bagumbayan, Daraga | Peñafrancia, Daraga | 240 |
| Tabon-tabon, Daraga | Talahib, Daraga | 247 |
| Binitayan, Daraga | San Roque, Daraga | 258 |
| Bañag, Daraga | Sagpon, Daraga | 309 |
| Bañadero, Daraga | Cullat, Daraga | 318 |
| Bagumbayan, Daraga | San Roque, Daraga | 324 |
| Bañag, Daraga | Ilawod Area Pob., Daraga | 328 |
| Bañag, Daraga | Tagas, Daraga | 330 |
| Dela Paz, Daraga | Lacag, Daraga | 331 |
| Bagumbayan, Daraga | Market Area Pob., Daraga | 333 |
| Dela Paz, Daraga | Pandan, Daraga | 335 |
| Dela Paz, Daraga | Tabon-tabon, Daraga | 336 |
| Sagpon, Daraga | Sipi, Daraga | 348 |
| Binitayan, Daraga | Sagpon, Daraga | 355 |
| Market Area Pob., Daraga | Tagas, Daraga | 373 |
| Sagpon, Daraga | San Roque, Daraga | 377 |

**Touch at a single corner only (8)**

| Barangay | Barangay |
|---|---|
| Anislag, Daraga | San Ramon, Daraga |
| Balinad, Daraga | Lacag, Daraga |
| Bascaran, Daraga | Gapo, Daraga |
| Burgos, Daraga | Kinawitan, Daraga |
| Burgos, Daraga | Tabon-tabon, Daraga |
| Gapo, Daraga | Pandan, Daraga |
| Mabini, Daraga | Maopi, Daraga |
| Maopi, Daraga | Mayon, Daraga |


## Pairs to check inside City of Legazpi

**Accepted although the outlines do not touch (5)**

| Barangay | Barangay | Gap (m) |
|---|---|---|
| Bgy. 47 - Arimbay, City of Legazpi | Bgy. 51 - Buyuan, City of Legazpi | 57.8 |
| Bgy. 19 - Cabagñan, City of Legazpi | Bgy. 36 - Kapantawan, City of Legazpi | 33.4 |
| Bgy. 21 - Binanuahan West, City of Legazpi | Bgy. 24 - Rizal Street, City of Legazpi | 45.6 |
| Bgy. 30 - Pigcale, City of Legazpi | Bgy. 34 - Oro Site-Magallanes St., City of Legazpi | 42.3 |
| Bgy. 33 - PNR-Peñaranda St.-Iraya, City of Legazpi | Bgy. 37 - Bitano, City of Legazpi | 54.4 |

**Left out, between 63.9 m and 191.7 m apart (54)**

| Barangay | Barangay | Gap (m) |
|---|---|---|
| Bgy. 25 - Lapu-lapu, City of Legazpi | Bgy. 29 - Sabang, City of Legazpi | 69 |
| Bgy. 25 - Lapu-lapu, City of Legazpi | Bgy. 30 - Pigcale, City of Legazpi | 69 |
| Bgy. 12 - Tula-tula, City of Legazpi | Bgy. 9 - Pinaric, City of Legazpi | 73 |
| Bgy. 13 - Ilawod West Pob., City of Legazpi | Bgy. 16 - Kawit-East Washington Drive, City of Legazpi | 76 |
| Bgy. 14 - Ilawod Pob., City of Legazpi | Bgy. 16 - Kawit-East Washington Drive, City of Legazpi | 77 |
| Bgy. 26 - Dinagaan, City of Legazpi | Bgy. 35 - Tinago, City of Legazpi | 79 |
| Bgy. 34 - Oro Site-Magallanes St., City of Legazpi | Bgy. 35 - Tinago, City of Legazpi | 80 |
| Bgy. 12 - Tula-tula, City of Legazpi | Bgy. 7 - Baño, City of Legazpi | 95 |
| Bgy. 13 - Ilawod West Pob., City of Legazpi | Bgy. 56 - Taysan, City of Legazpi | 97 |
| Bgy. 22 - Binanuahan East, City of Legazpi | Bgy. 20 - Cabagñan East, City of Legazpi | 98 |
| Bgy. 23 - Imperial Court Subd., City of Legazpi | Bgy. 27 - Victory Village South, City of Legazpi | 98 |
| Bgy. 23 - Imperial Court Subd., City of Legazpi | Bgy. 58 - Buragwis, City of Legazpi | 99 |
| Bgy. 28 - Victory Village North, City of Legazpi | Bgy. 30 - Pigcale, City of Legazpi | 101 |
| Bgy. 45 - Dita, City of Legazpi | Bgy. 42 - Rawis, City of Legazpi | 101 |
| Bgy. 25 - Lapu-lapu, City of Legazpi | Bgy. 57 - Dap-dap, City of Legazpi | 102 |
| Bgy. 28 - Victory Village North, City of Legazpi | Bgy. 57 - Dap-dap, City of Legazpi | 102 |
| Bgy. 22 - Binanuahan East, City of Legazpi | Bgy. 56 - Taysan, City of Legazpi | 102 |
| Bgy. 19 - Cabagñan, City of Legazpi | Bgy. 22 - Binanuahan East, City of Legazpi | 103 |
| Bgy. 23 - Imperial Court Subd., City of Legazpi | Bgy. 25 - Lapu-lapu, City of Legazpi | 103 |
| Bgy. 23 - Imperial Court Subd., City of Legazpi | Bgy. 28 - Victory Village North, City of Legazpi | 103 |
| Bgy. 5 - Sagmin Pob., City of Legazpi | Bgy. 10 - Cabugao, City of Legazpi | 104 |
| Bgy. 25 - Lapu-lapu, City of Legazpi | Bgy. 31 - Centro-Baybay, City of Legazpi | 108 |
| Bgy. 36 - Kapantawan, City of Legazpi | Bgy. 31 - Centro-Baybay, City of Legazpi | 110 |
| Bgy. 6 - Bañadero Pob., City of Legazpi | Bgy. 7 - Baño, City of Legazpi | 110 |
| Bgy. 29 - Sabang, City of Legazpi | Bgy. 31 - Centro-Baybay, City of Legazpi | 113 |
| Bgy. 34 - Oro Site-Magallanes St., City of Legazpi | Bgy. 32 - San Roque, City of Legazpi | 116 |
| Bgy. 17 - Rizal Street., Ilawod, City of Legazpi | Bgy. 10 - Cabugao, City of Legazpi | 120 |
| Bgy. 14 - Ilawod Pob., City of Legazpi | Bgy. 10 - Cabugao, City of Legazpi | 121 |
| Bgy. 11 - Maoyod Pob., City of Legazpi | Bgy. 13 - Ilawod West Pob., City of Legazpi | 128 |
| Bgy. 6 - Bañadero Pob., City of Legazpi | Bgy. 10 - Cabugao, City of Legazpi | 132 |
| Bgy. 16 - Kawit-East Washington Drive, City of Legazpi | Bgy. 10 - Cabugao, City of Legazpi | 132 |
| Bgy. 1 - Em's Barrio, City of Legazpi | Bgy. 4 - Sagpon Pob., City of Legazpi | 137 |
| Bgy. 3 - Em's Barrio East, City of Legazpi | Bgy. 6 - Bañadero Pob., City of Legazpi | 141 |
| Bgy. 37 - Bitano, City of Legazpi | Bgy. 24 - Rizal Street, City of Legazpi | 143 |
| Bgy. 12 - Tula-tula, City of Legazpi | Bgy. 17 - Rizal Street., Ilawod, City of Legazpi | 143 |
| Bgy. 36 - Kapantawan, City of Legazpi | Bgy. 30 - Pigcale, City of Legazpi | 145 |
| Bgy. 29 - Sabang, City of Legazpi | Bgy. 34 - Oro Site-Magallanes St., City of Legazpi | 148 |
| Bgy. 11 - Maoyod Pob., City of Legazpi | Bgy. 56 - Taysan, City of Legazpi | 154 |
| Bgy. 15 - Ilawod East Pob., City of Legazpi | Bgy. 16 - Kawit-East Washington Drive, City of Legazpi | 159 |
| Bgy. 22 - Binanuahan East, City of Legazpi | Bgy. 24 - Rizal Street, City of Legazpi | 161 |
| Bgy. 4 - Sagpon Pob., City of Legazpi | Bgy. 9 - Pinaric, City of Legazpi | 162 |
| Bgy. 20 - Cabagñan East, City of Legazpi | Bgy. 56 - Taysan, City of Legazpi | 167 |
| Bgy. 8 - Bagumbayan, City of Legazpi | Bgy. 9 - Pinaric, City of Legazpi | 167 |
| Bgy. 20 - Cabagñan East, City of Legazpi | Bgy. 58 - Buragwis, City of Legazpi | 167 |
| Bgy. 19 - Cabagñan, City of Legazpi | Bgy. 23 - Imperial Court Subd., City of Legazpi | 170 |
| Bgy. 13 - Ilawod West Pob., City of Legazpi | Bgy. 9 - Pinaric, City of Legazpi | 174 |
| Bgy. 35 - Tinago, City of Legazpi | Bgy. 37 - Bitano, City of Legazpi | 175 |
| Bgy. 42 - Rawis, City of Legazpi | Bgy. 32 - San Roque, City of Legazpi | 177 |
| Bgy. 29 - Sabang, City of Legazpi | Bgy. 36 - Kapantawan, City of Legazpi | 179 |
| Bgy. 16 - Kawit-East Washington Drive, City of Legazpi | Bgy. 5 - Sagmin Pob., City of Legazpi | 179 |
| Bgy. 16 - Kawit-East Washington Drive, City of Legazpi | Bgy. 18 - Cabagñan West, City of Legazpi | 180 |
| Bgy. 4 - Sagpon Pob., City of Legazpi | Bgy. 7 - Baño, City of Legazpi | 183 |
| Bgy. 31 - Centro-Baybay, City of Legazpi | Bgy. 35 - Tinago, City of Legazpi | 187 |
| Bgy. 11 - Maoyod Pob., City of Legazpi | Bgy. 7 - Baño, City of Legazpi | 190 |

**Touch at a single corner only (12)**

| Barangay | Barangay |
|---|---|
| Bgy. 66 - Banquerohan, City of Legazpi | Bgy. 70 - Cagbacong, City of Legazpi |
| Bgy. 13 - Ilawod West Pob., City of Legazpi | Bgy. 17 - Rizal Street., Ilawod, City of Legazpi |
| Bgy. 14 - Ilawod Pob., City of Legazpi | Bgy. 7 - Baño, City of Legazpi |
| Bgy. 19 - Cabagñan, City of Legazpi | Bgy. 58 - Buragwis, City of Legazpi |
| Bgy. 21 - Binanuahan West, City of Legazpi | Bgy. 56 - Taysan, City of Legazpi |
| Bgy. 25 - Lapu-lapu, City of Legazpi | Bgy. 27 - Victory Village South, City of Legazpi |
| Bgy. 25 - Lapu-lapu, City of Legazpi | Bgy. 34 - Oro Site-Magallanes St., City of Legazpi |
| Bgy. 26 - Dinagaan, City of Legazpi | Bgy. 36 - Kapantawan, City of Legazpi |
| Bgy. 28 - Victory Village North, City of Legazpi | Bgy. 24 - Rizal Street, City of Legazpi |
| Bgy. 67 - Bariis, City of Legazpi | Bgy. 68 - San Francisco, City of Legazpi |
| Bgy. 41 - Bogtong, City of Legazpi | Bgy. 42 - Rawis, City of Legazpi |
| Bgy. 38 - Gogon, City of Legazpi | Bgy. 43 - Tamaoyan, City of Legazpi |

## Neighbours of each barangay in Daraga

- **Alcala** (6): Bañadero, Daraga; Bgy. 44 - Pawa, City of Legazpi; Bgy. 54 - Mabinit, City of Legazpi; Kilicao, Daraga; Malobago, Daraga; Matnog, Daraga
- **Alobo** (4): Burgos, Daraga; Gapo, Daraga; Inarado, Daraga; Mabini, Daraga
- **Anislag** (6): Bgy. 65 - Imalnod, City of Legazpi (outlines overlap); Maopi, Daraga; Mayon, Daraga; Namantao, Daraga; San Ramon, Daraga (corner only); Talahib, Daraga
- **Bagumbayan** (6): Bgy. 2 - Em's Barrio South, City of Legazpi (outlines overlap); Bgy. 55 - Estanza, City of Legazpi (outlines overlap); Ilawod Area Pob., Daraga; Kiwalo, Daraga; Sagpon, Daraga; Sipi, Daraga
- **Balinad** (8): Dela Paz, Daraga; Dinoronan, Daraga; Gapo, Daraga; Kidaco, Daraga; Kimantong, Daraga; Lacag, Daraga (corner only); Pandan, Daraga; Peñafrancia, Daraga
- **Bascaran** (6): Burgos, Daraga; Gabawan, Daraga; Gapo, Daraga (corner only); Namantao, Daraga; Tabon-tabon, Daraga; Talahib, Daraga
- **Bañadero** (6): Alcala, Daraga; Budiao, Daraga; Busay, Daraga; Malobago, Daraga; Matnog, Daraga; Mi-isi, Daraga
- **Bañag** (7): Binitayan, Daraga; Cullat, Daraga; Kidaco, Daraga; Malobago, Daraga; Market Area Pob., Daraga; Maroroy, Daraga; San Roque, Daraga
- **Bigao** (4): San Rafael, Daraga; San Ramon, Daraga; San Vicente Grande, Daraga; Villahermosa, Daraga
- **Binitayan** (5): Bañag, Daraga; Kilicao, Daraga; Malobago, Daraga; Maroroy, Daraga; Tagas, Daraga
- **Bongalon** (4): Busay, Daraga; Cullat, Daraga; Kidaco, Daraga; Pandan, Daraga
- **Budiao** (5): Bañadero, Daraga; Busay, Daraga; Malabog, Daraga; Mi-isi, Daraga; Salvacion, Daraga
- **Burgos** (8): Alobo, Daraga; Bascaran, Daraga; Gapo, Daraga; Kinawitan, Daraga (corner only); Mabini, Daraga; Maopi, Daraga; Namantao, Daraga; Tabon-tabon, Daraga (corner only)
- **Busay** (7): Bañadero, Daraga; Bongalon, Daraga; Budiao, Daraga; Cullat, Daraga; Malabog, Daraga; Malobago, Daraga; Pandan, Daraga
- **Canarom** (3): Nabasan, Daraga; San Rafael, Daraga; San Ramon, Daraga
- **Cullat** (5): Bañag, Daraga; Bongalon, Daraga; Busay, Daraga; Kidaco, Daraga; Malobago, Daraga
- **Dela Paz** (3): Balinad, Daraga; Dinoronan, Daraga; Gapo, Daraga
- **Dinoronan** (5): Balinad, Daraga; Dela Paz, Daraga; Gapo, Daraga; Peñafrancia, Daraga; Tabon-tabon, Daraga
- **Gabawan** (7): Bascaran, Daraga; Bgy. 55 - Estanza, City of Legazpi (outlines overlap); Bgy. 63 - Mariawa, City of Legazpi; Kiwalo, Daraga; Peñafrancia, Daraga; Tabon-tabon, Daraga; Talahib, Daraga
- **Gapo** (10): Alobo, Daraga; Balinad, Daraga; Bascaran, Daraga (corner only); Burgos, Daraga; Dela Paz, Daraga; Dinoronan, Daraga; Inarado, Daraga; Lacag, Daraga; Pandan, Daraga (corner only); Tabon-tabon, Daraga
- **Ibaugan** (2): Nabasan, Daraga; San Vicente Grande, Daraga
- **Ilawod Area Pob.** (6): Bagumbayan, Daraga; Kimantong, Daraga; Market Area Pob., Daraga; Sagpon, Daraga; San Roque, Daraga; Sipi, Daraga
- **Inarado** (3): Alobo, Daraga; Gapo, Daraga; Lacag, Daraga
- **Kidaco** (7): Balinad, Daraga; Bañag, Daraga; Bongalon, Daraga; Cullat, Daraga; Kimantong, Daraga; Pandan, Daraga; San Roque, Daraga
- **Kilicao** (6): Alcala, Daraga; Bgy. 41 - Bogtong, City of Legazpi (corner only); Bgy. 44 - Pawa, City of Legazpi; Binitayan, Daraga; Malobago, Daraga; Tagas, Daraga
- **Kimantong** (7): Balinad, Daraga; Ilawod Area Pob., Daraga; Kidaco, Daraga; Market Area Pob., Daraga (87.7 m apart); Peñafrancia, Daraga; San Roque, Daraga; Sipi, Daraga
- **Kinawitan** (4): Burgos, Daraga (corner only); Mabini, Daraga; Maopi, Daraga; San Vicente Pequeño, Daraga
- **Kiwalo** (6): Bagumbayan, Daraga; Bgy. 2 - Em's Barrio South, City of Legazpi (98 m apart); Bgy. 55 - Estanza, City of Legazpi (outlines overlap); Gabawan, Daraga; Peñafrancia, Daraga; Sipi, Daraga
- **Lacag** (6): Balinad, Daraga (corner only); Gapo, Daraga; Inarado, Daraga; Malabog, Daraga; Pandan, Daraga; Salvacion, Daraga
- **Mabini** (4): Alobo, Daraga; Burgos, Daraga; Kinawitan, Daraga; Maopi, Daraga (corner only)
- **Malabog** (5): Budiao, Daraga; Busay, Daraga; Lacag, Daraga; Pandan, Daraga; Salvacion, Daraga
- **Malobago** (7): Alcala, Daraga; Bañadero, Daraga; Bañag, Daraga; Binitayan, Daraga; Busay, Daraga; Cullat, Daraga; Kilicao, Daraga
- **Maopi** (8): Anislag, Daraga; Burgos, Daraga; Kinawitan, Daraga; Mabini, Daraga (corner only); Mayon, Daraga (corner only); Namantao, Daraga; San Ramon, Daraga; San Vicente Pequeño, Daraga
- **Market Area Pob.** (7): Bañag, Daraga; Ilawod Area Pob., Daraga; Kimantong, Daraga (87.7 m apart); Maroroy, Daraga; Sagpon, Daraga; San Roque, Daraga; Sipi, Daraga (101.5 m apart)
- **Maroroy** (6): Bañag, Daraga; Bgy. 1 - Em's Barrio, City of Legazpi (49.3 m apart); Binitayan, Daraga; Market Area Pob., Daraga; Sagpon, Daraga; Tagas, Daraga
- **Matnog** (4): Alcala, Daraga; Bañadero, Daraga; Bgy. 54 - Mabinit, City of Legazpi; Mi-isi, Daraga
- **Mayon** (6): Anislag, Daraga; Bgy. 65 - Imalnod, City of Legazpi; Bgy. 66 - Banquerohan, City of Legazpi (corner only); Maopi, Daraga (corner only); San Ramon, Daraga; Villahermosa, Daraga
- **Mi-isi** (6): Bañadero, Daraga; Bgy. 50 - Padang, City of Legazpi; Bgy. 54 - Mabinit, City of Legazpi; Budiao, Daraga; Matnog, Daraga; Salvacion, Daraga
- **Nabasan** (4): Canarom, Daraga; Ibaugan, Daraga; San Rafael, Daraga; San Vicente Grande, Daraga
- **Namantao** (5): Anislag, Daraga; Bascaran, Daraga; Burgos, Daraga; Maopi, Daraga; Talahib, Daraga
- **Pandan** (7): Balinad, Daraga; Bongalon, Daraga; Busay, Daraga; Gapo, Daraga (corner only); Kidaco, Daraga; Lacag, Daraga; Malabog, Daraga
- **Peñafrancia** (7): Balinad, Daraga; Dinoronan, Daraga; Gabawan, Daraga; Kimantong, Daraga; Kiwalo, Daraga; Sipi, Daraga; Tabon-tabon, Daraga
- **Sagpon** (6): Bagumbayan, Daraga; Bgy. 1 - Em's Barrio, City of Legazpi (49.3 m apart); Bgy. 2 - Em's Barrio South, City of Legazpi; Ilawod Area Pob., Daraga; Market Area Pob., Daraga; Maroroy, Daraga
- **Salvacion** (4): Budiao, Daraga; Lacag, Daraga; Malabog, Daraga; Mi-isi, Daraga
- **San Rafael** (5): Bigao, Daraga; Canarom, Daraga; Nabasan, Daraga; San Ramon, Daraga; San Vicente Grande, Daraga
- **San Ramon** (7): Anislag, Daraga (corner only); Bigao, Daraga; Canarom, Daraga; Maopi, Daraga; Mayon, Daraga; San Rafael, Daraga; Villahermosa, Daraga
- **San Roque** (6): Bañag, Daraga; Ilawod Area Pob., Daraga; Kidaco, Daraga; Kimantong, Daraga; Market Area Pob., Daraga; Sipi, Daraga (52.2 m apart)
- **San Vicente Grande** (4): Bigao, Daraga; Ibaugan, Daraga; Nabasan, Daraga; San Rafael, Daraga
- **San Vicente Pequeño** (2): Kinawitan, Daraga; Maopi, Daraga
- **Sipi** (7): Bagumbayan, Daraga; Ilawod Area Pob., Daraga; Kimantong, Daraga; Kiwalo, Daraga; Market Area Pob., Daraga (101.5 m apart); Peñafrancia, Daraga; San Roque, Daraga (52.2 m apart)
- **Tabon-tabon** (6): Bascaran, Daraga; Burgos, Daraga (corner only); Dinoronan, Daraga; Gabawan, Daraga; Gapo, Daraga; Peñafrancia, Daraga
- **Tagas** (5): Bgy. 40 - Cruzada, City of Legazpi (corner only); Bgy. 41 - Bogtong, City of Legazpi; Binitayan, Daraga; Kilicao, Daraga; Maroroy, Daraga
- **Talahib** (6): Anislag, Daraga; Bascaran, Daraga; Bgy. 63 - Mariawa, City of Legazpi (outlines overlap); Bgy. 65 - Imalnod, City of Legazpi; Gabawan, Daraga; Namantao, Daraga
- **Villahermosa** (6): Bgy. 65 - Imalnod, City of Legazpi (corner only); Bgy. 66 - Banquerohan, City of Legazpi; Bgy. 67 - Bariis, City of Legazpi (corner only); Bigao, Daraga; Mayon, Daraga; San Ramon, Daraga

## Neighbours of each barangay in City of Legazpi

- **Bgy. 1 - Em's Barrio** (6): Bgy. 2 - Em's Barrio South, City of Legazpi; Bgy. 3 - Em's Barrio East, City of Legazpi; Bgy. 40 - Cruzada, City of Legazpi; Bgy. 8 - Bagumbayan, City of Legazpi; Maroroy, Daraga (49.3 m apart); Sagpon, Daraga (49.3 m apart)
- **Bgy. 10 - Cabugao** (5): Bgy. 11 - Maoyod Pob., City of Legazpi; Bgy. 12 - Tula-tula, City of Legazpi; Bgy. 13 - Ilawod West Pob., City of Legazpi; Bgy. 7 - Baño, City of Legazpi; Bgy. 9 - Pinaric, City of Legazpi
- **Bgy. 11 - Maoyod Pob.** (4): Bgy. 10 - Cabugao, City of Legazpi; Bgy. 12 - Tula-tula, City of Legazpi; Bgy. 55 - Estanza, City of Legazpi; Bgy. 9 - Pinaric, City of Legazpi
- **Bgy. 12 - Tula-tula** (6): Bgy. 10 - Cabugao, City of Legazpi; Bgy. 11 - Maoyod Pob., City of Legazpi; Bgy. 13 - Ilawod West Pob., City of Legazpi; Bgy. 14 - Ilawod Pob., City of Legazpi; Bgy. 55 - Estanza, City of Legazpi; Bgy. 56 - Taysan, City of Legazpi
- **Bgy. 13 - Ilawod West Pob.** (5): Bgy. 10 - Cabugao, City of Legazpi; Bgy. 12 - Tula-tula, City of Legazpi; Bgy. 14 - Ilawod Pob., City of Legazpi; Bgy. 17 - Rizal Street., Ilawod, City of Legazpi (corner only); Bgy. 7 - Baño, City of Legazpi
- **Bgy. 14 - Ilawod Pob.** (6): Bgy. 12 - Tula-tula, City of Legazpi; Bgy. 13 - Ilawod West Pob., City of Legazpi; Bgy. 15 - Ilawod East Pob., City of Legazpi; Bgy. 17 - Rizal Street., Ilawod, City of Legazpi; Bgy. 56 - Taysan, City of Legazpi; Bgy. 7 - Baño, City of Legazpi (corner only)
- **Bgy. 15 - Ilawod East Pob.** (4): Bgy. 14 - Ilawod Pob., City of Legazpi; Bgy. 17 - Rizal Street., Ilawod, City of Legazpi; Bgy. 18 - Cabagñan West, City of Legazpi; Bgy. 56 - Taysan, City of Legazpi
- **Bgy. 16 - Kawit-East Washington Drive** (4): Bgy. 17 - Rizal Street., Ilawod, City of Legazpi; Bgy. 40 - Cruzada, City of Legazpi; Bgy. 7 - Baño, City of Legazpi; Bgy. 8 - Bagumbayan, City of Legazpi
- **Bgy. 17 - Rizal Street., Ilawod** (7): Bgy. 13 - Ilawod West Pob., City of Legazpi (corner only); Bgy. 14 - Ilawod Pob., City of Legazpi; Bgy. 15 - Ilawod East Pob., City of Legazpi; Bgy. 16 - Kawit-East Washington Drive, City of Legazpi; Bgy. 18 - Cabagñan West, City of Legazpi; Bgy. 40 - Cruzada, City of Legazpi; Bgy. 7 - Baño, City of Legazpi
- **Bgy. 18 - Cabagñan West** (6): Bgy. 15 - Ilawod East Pob., City of Legazpi; Bgy. 17 - Rizal Street., Ilawod, City of Legazpi; Bgy. 19 - Cabagñan, City of Legazpi; Bgy. 37 - Bitano, City of Legazpi; Bgy. 40 - Cruzada, City of Legazpi; Bgy. 56 - Taysan, City of Legazpi
- **Bgy. 19 - Cabagñan** (7): Bgy. 18 - Cabagñan West, City of Legazpi; Bgy. 20 - Cabagñan East, City of Legazpi; Bgy. 21 - Binanuahan West, City of Legazpi; Bgy. 36 - Kapantawan, City of Legazpi (33.4 m apart); Bgy. 37 - Bitano, City of Legazpi; Bgy. 56 - Taysan, City of Legazpi; Bgy. 58 - Buragwis, City of Legazpi (corner only)
- **Bgy. 2 - Em's Barrio South** (8): Bagumbayan, Daraga (outlines overlap); Bgy. 1 - Em's Barrio, City of Legazpi; Bgy. 3 - Em's Barrio East, City of Legazpi; Bgy. 4 - Sagpon Pob., City of Legazpi; Bgy. 55 - Estanza, City of Legazpi; Bgy. 6 - Bañadero Pob., City of Legazpi; Kiwalo, Daraga (98 m apart); Sagpon, Daraga
- **Bgy. 20 - Cabagñan East** (6): Bgy. 19 - Cabagñan, City of Legazpi; Bgy. 21 - Binanuahan West, City of Legazpi; Bgy. 23 - Imperial Court Subd., City of Legazpi; Bgy. 24 - Rizal Street, City of Legazpi; Bgy. 36 - Kapantawan, City of Legazpi; Bgy. 37 - Bitano, City of Legazpi
- **Bgy. 21 - Binanuahan West** (7): Bgy. 19 - Cabagñan, City of Legazpi; Bgy. 20 - Cabagñan East, City of Legazpi; Bgy. 22 - Binanuahan East, City of Legazpi; Bgy. 23 - Imperial Court Subd., City of Legazpi; Bgy. 24 - Rizal Street, City of Legazpi (45.6 m apart); Bgy. 56 - Taysan, City of Legazpi (corner only); Bgy. 58 - Buragwis, City of Legazpi
- **Bgy. 22 - Binanuahan East** (4): Bgy. 21 - Binanuahan West, City of Legazpi; Bgy. 23 - Imperial Court Subd., City of Legazpi; Bgy. 57 - Dap-dap, City of Legazpi; Bgy. 58 - Buragwis, City of Legazpi
- **Bgy. 23 - Imperial Court Subd.** (5): Bgy. 20 - Cabagñan East, City of Legazpi; Bgy. 21 - Binanuahan West, City of Legazpi; Bgy. 22 - Binanuahan East, City of Legazpi; Bgy. 24 - Rizal Street, City of Legazpi; Bgy. 57 - Dap-dap, City of Legazpi
- **Bgy. 24 - Rizal Street** (9): Bgy. 20 - Cabagñan East, City of Legazpi; Bgy. 21 - Binanuahan West, City of Legazpi (45.6 m apart); Bgy. 23 - Imperial Court Subd., City of Legazpi; Bgy. 25 - Lapu-lapu, City of Legazpi; Bgy. 27 - Victory Village South, City of Legazpi; Bgy. 28 - Victory Village North, City of Legazpi (corner only); Bgy. 35 - Tinago, City of Legazpi; Bgy. 36 - Kapantawan, City of Legazpi; Bgy. 57 - Dap-dap, City of Legazpi
- **Bgy. 25 - Lapu-lapu** (7): Bgy. 24 - Rizal Street, City of Legazpi; Bgy. 26 - Dinagaan, City of Legazpi; Bgy. 27 - Victory Village South, City of Legazpi (corner only); Bgy. 28 - Victory Village North, City of Legazpi; Bgy. 34 - Oro Site-Magallanes St., City of Legazpi (corner only); Bgy. 35 - Tinago, City of Legazpi; Bgy. 36 - Kapantawan, City of Legazpi
- **Bgy. 26 - Dinagaan** (7): Bgy. 25 - Lapu-lapu, City of Legazpi; Bgy. 28 - Victory Village North, City of Legazpi; Bgy. 29 - Sabang, City of Legazpi; Bgy. 30 - Pigcale, City of Legazpi; Bgy. 31 - Centro-Baybay, City of Legazpi; Bgy. 34 - Oro Site-Magallanes St., City of Legazpi; Bgy. 36 - Kapantawan, City of Legazpi (corner only)
- **Bgy. 27 - Victory Village South** (4): Bgy. 24 - Rizal Street, City of Legazpi; Bgy. 25 - Lapu-lapu, City of Legazpi (corner only); Bgy. 28 - Victory Village North, City of Legazpi; Bgy. 57 - Dap-dap, City of Legazpi
- **Bgy. 28 - Victory Village North** (5): Bgy. 24 - Rizal Street, City of Legazpi (corner only); Bgy. 25 - Lapu-lapu, City of Legazpi; Bgy. 26 - Dinagaan, City of Legazpi; Bgy. 27 - Victory Village South, City of Legazpi; Bgy. 29 - Sabang, City of Legazpi
- **Bgy. 29 - Sabang** (3): Bgy. 26 - Dinagaan, City of Legazpi; Bgy. 28 - Victory Village North, City of Legazpi; Bgy. 30 - Pigcale, City of Legazpi
- **Bgy. 3 - Em's Barrio East** (4): Bgy. 1 - Em's Barrio, City of Legazpi; Bgy. 2 - Em's Barrio South, City of Legazpi; Bgy. 4 - Sagpon Pob., City of Legazpi; Bgy. 8 - Bagumbayan, City of Legazpi
- **Bgy. 30 - Pigcale** (4): Bgy. 26 - Dinagaan, City of Legazpi; Bgy. 29 - Sabang, City of Legazpi; Bgy. 31 - Centro-Baybay, City of Legazpi; Bgy. 34 - Oro Site-Magallanes St., City of Legazpi (42.3 m apart)
- **Bgy. 31 - Centro-Baybay** (5): Bgy. 26 - Dinagaan, City of Legazpi; Bgy. 30 - Pigcale, City of Legazpi; Bgy. 32 - San Roque, City of Legazpi; Bgy. 33 - PNR-Peñaranda St.-Iraya, City of Legazpi; Bgy. 34 - Oro Site-Magallanes St., City of Legazpi
- **Bgy. 32 - San Roque** (3): Bgy. 31 - Centro-Baybay, City of Legazpi; Bgy. 33 - PNR-Peñaranda St.-Iraya, City of Legazpi; Bgy. 39 - Bonot, City of Legazpi
- **Bgy. 33 - PNR-Peñaranda St.-Iraya** (6): Bgy. 31 - Centro-Baybay, City of Legazpi; Bgy. 32 - San Roque, City of Legazpi; Bgy. 34 - Oro Site-Magallanes St., City of Legazpi; Bgy. 37 - Bitano, City of Legazpi (54.4 m apart); Bgy. 38 - Gogon, City of Legazpi; Bgy. 39 - Bonot, City of Legazpi
- **Bgy. 34 - Oro Site-Magallanes St.** (8): Bgy. 25 - Lapu-lapu, City of Legazpi (corner only); Bgy. 26 - Dinagaan, City of Legazpi; Bgy. 30 - Pigcale, City of Legazpi (42.3 m apart); Bgy. 31 - Centro-Baybay, City of Legazpi; Bgy. 33 - PNR-Peñaranda St.-Iraya, City of Legazpi; Bgy. 36 - Kapantawan, City of Legazpi; Bgy. 37 - Bitano, City of Legazpi; Bgy. 38 - Gogon, City of Legazpi
- **Bgy. 35 - Tinago** (3): Bgy. 24 - Rizal Street, City of Legazpi; Bgy. 25 - Lapu-lapu, City of Legazpi; Bgy. 36 - Kapantawan, City of Legazpi
- **Bgy. 36 - Kapantawan** (8): Bgy. 19 - Cabagñan, City of Legazpi (33.4 m apart); Bgy. 20 - Cabagñan East, City of Legazpi; Bgy. 24 - Rizal Street, City of Legazpi; Bgy. 25 - Lapu-lapu, City of Legazpi; Bgy. 26 - Dinagaan, City of Legazpi (corner only); Bgy. 34 - Oro Site-Magallanes St., City of Legazpi; Bgy. 35 - Tinago, City of Legazpi; Bgy. 37 - Bitano, City of Legazpi
- **Bgy. 37 - Bitano** (8): Bgy. 18 - Cabagñan West, City of Legazpi; Bgy. 19 - Cabagñan, City of Legazpi; Bgy. 20 - Cabagñan East, City of Legazpi; Bgy. 33 - PNR-Peñaranda St.-Iraya, City of Legazpi (54.4 m apart); Bgy. 34 - Oro Site-Magallanes St., City of Legazpi; Bgy. 36 - Kapantawan, City of Legazpi; Bgy. 38 - Gogon, City of Legazpi; Bgy. 40 - Cruzada, City of Legazpi
- **Bgy. 38 - Gogon** (8): Bgy. 33 - PNR-Peñaranda St.-Iraya, City of Legazpi; Bgy. 34 - Oro Site-Magallanes St., City of Legazpi; Bgy. 37 - Bitano, City of Legazpi; Bgy. 39 - Bonot, City of Legazpi; Bgy. 40 - Cruzada, City of Legazpi; Bgy. 41 - Bogtong, City of Legazpi; Bgy. 42 - Rawis, City of Legazpi; Bgy. 43 - Tamaoyan, City of Legazpi (corner only)
- **Bgy. 39 - Bonot** (4): Bgy. 32 - San Roque, City of Legazpi; Bgy. 33 - PNR-Peñaranda St.-Iraya, City of Legazpi; Bgy. 38 - Gogon, City of Legazpi; Bgy. 42 - Rawis, City of Legazpi
- **Bgy. 4 - Sagpon Pob.** (5): Bgy. 2 - Em's Barrio South, City of Legazpi; Bgy. 3 - Em's Barrio East, City of Legazpi; Bgy. 5 - Sagmin Pob., City of Legazpi; Bgy. 6 - Bañadero Pob., City of Legazpi; Bgy. 8 - Bagumbayan, City of Legazpi
- **Bgy. 40 - Cruzada** (9): Bgy. 1 - Em's Barrio, City of Legazpi; Bgy. 16 - Kawit-East Washington Drive, City of Legazpi; Bgy. 17 - Rizal Street., Ilawod, City of Legazpi; Bgy. 18 - Cabagñan West, City of Legazpi; Bgy. 37 - Bitano, City of Legazpi; Bgy. 38 - Gogon, City of Legazpi; Bgy. 41 - Bogtong, City of Legazpi; Bgy. 8 - Bagumbayan, City of Legazpi; Tagas, Daraga (corner only)
- **Bgy. 41 - Bogtong** (7): Bgy. 38 - Gogon, City of Legazpi; Bgy. 40 - Cruzada, City of Legazpi; Bgy. 42 - Rawis, City of Legazpi (corner only); Bgy. 43 - Tamaoyan, City of Legazpi; Bgy. 44 - Pawa, City of Legazpi; Kilicao, Daraga (corner only); Tagas, Daraga
- **Bgy. 42 - Rawis** (6): Bgy. 38 - Gogon, City of Legazpi; Bgy. 39 - Bonot, City of Legazpi; Bgy. 41 - Bogtong, City of Legazpi (corner only); Bgy. 43 - Tamaoyan, City of Legazpi; Bgy. 46 - San Joaquin, City of Legazpi; Bgy. 47 - Arimbay, City of Legazpi
- **Bgy. 43 - Tamaoyan** (6): Bgy. 38 - Gogon, City of Legazpi (corner only); Bgy. 41 - Bogtong, City of Legazpi; Bgy. 42 - Rawis, City of Legazpi; Bgy. 44 - Pawa, City of Legazpi; Bgy. 45 - Dita, City of Legazpi; Bgy. 46 - San Joaquin, City of Legazpi
- **Bgy. 44 - Pawa** (7): Alcala, Daraga; Bgy. 41 - Bogtong, City of Legazpi; Bgy. 43 - Tamaoyan, City of Legazpi; Bgy. 45 - Dita, City of Legazpi; Bgy. 53 - Bonga, City of Legazpi; Bgy. 54 - Mabinit, City of Legazpi; Kilicao, Daraga
- **Bgy. 45 - Dita** (5): Bgy. 43 - Tamaoyan, City of Legazpi; Bgy. 44 - Pawa, City of Legazpi; Bgy. 46 - San Joaquin, City of Legazpi; Bgy. 48 - Bagong Abre, City of Legazpi; Bgy. 53 - Bonga, City of Legazpi
- **Bgy. 46 - San Joaquin** (5): Bgy. 42 - Rawis, City of Legazpi; Bgy. 43 - Tamaoyan, City of Legazpi; Bgy. 45 - Dita, City of Legazpi; Bgy. 47 - Arimbay, City of Legazpi; Bgy. 48 - Bagong Abre, City of Legazpi
- **Bgy. 47 - Arimbay** (5): Bgy. 42 - Rawis, City of Legazpi; Bgy. 46 - San Joaquin, City of Legazpi; Bgy. 48 - Bagong Abre, City of Legazpi; Bgy. 49 - Bigaa, City of Legazpi; Bgy. 51 - Buyuan, City of Legazpi (57.8 m apart)
- **Bgy. 48 - Bagong Abre** (7): Bgy. 45 - Dita, City of Legazpi; Bgy. 46 - San Joaquin, City of Legazpi; Bgy. 47 - Arimbay, City of Legazpi; Bgy. 49 - Bigaa, City of Legazpi; Bgy. 51 - Buyuan, City of Legazpi; Bgy. 52 - Matanag, City of Legazpi; Bgy. 53 - Bonga, City of Legazpi
- **Bgy. 49 - Bigaa** (4): Bgy. 47 - Arimbay, City of Legazpi; Bgy. 48 - Bagong Abre, City of Legazpi; Bgy. 50 - Padang, City of Legazpi; Bgy. 51 - Buyuan, City of Legazpi
- **Bgy. 5 - Sagmin Pob.** (5): Bgy. 4 - Sagpon Pob., City of Legazpi; Bgy. 6 - Bañadero Pob., City of Legazpi; Bgy. 7 - Baño, City of Legazpi; Bgy. 8 - Bagumbayan, City of Legazpi; Bgy. 9 - Pinaric, City of Legazpi
- **Bgy. 50 - Padang** (6): Bgy. 49 - Bigaa, City of Legazpi; Bgy. 51 - Buyuan, City of Legazpi; Bgy. 52 - Matanag, City of Legazpi; Bgy. 53 - Bonga, City of Legazpi; Bgy. 54 - Mabinit, City of Legazpi; Mi-isi, Daraga
- **Bgy. 51 - Buyuan** (5): Bgy. 47 - Arimbay, City of Legazpi (57.8 m apart); Bgy. 48 - Bagong Abre, City of Legazpi; Bgy. 49 - Bigaa, City of Legazpi; Bgy. 50 - Padang, City of Legazpi; Bgy. 52 - Matanag, City of Legazpi
- **Bgy. 52 - Matanag** (4): Bgy. 48 - Bagong Abre, City of Legazpi; Bgy. 50 - Padang, City of Legazpi; Bgy. 51 - Buyuan, City of Legazpi; Bgy. 53 - Bonga, City of Legazpi
- **Bgy. 53 - Bonga** (6): Bgy. 44 - Pawa, City of Legazpi; Bgy. 45 - Dita, City of Legazpi; Bgy. 48 - Bagong Abre, City of Legazpi; Bgy. 50 - Padang, City of Legazpi; Bgy. 52 - Matanag, City of Legazpi; Bgy. 54 - Mabinit, City of Legazpi
- **Bgy. 54 - Mabinit** (6): Alcala, Daraga; Bgy. 44 - Pawa, City of Legazpi; Bgy. 50 - Padang, City of Legazpi; Bgy. 53 - Bonga, City of Legazpi; Matnog, Daraga; Mi-isi, Daraga
- **Bgy. 55 - Estanza** (10): Bagumbayan, Daraga (outlines overlap); Bgy. 11 - Maoyod Pob., City of Legazpi; Bgy. 12 - Tula-tula, City of Legazpi; Bgy. 2 - Em's Barrio South, City of Legazpi; Bgy. 56 - Taysan, City of Legazpi; Bgy. 6 - Bañadero Pob., City of Legazpi; Bgy. 63 - Mariawa, City of Legazpi; Bgy. 9 - Pinaric, City of Legazpi; Gabawan, Daraga (outlines overlap); Kiwalo, Daraga (outlines overlap)
- **Bgy. 56 - Taysan** (12): Bgy. 12 - Tula-tula, City of Legazpi; Bgy. 14 - Ilawod Pob., City of Legazpi; Bgy. 15 - Ilawod East Pob., City of Legazpi; Bgy. 18 - Cabagñan West, City of Legazpi; Bgy. 19 - Cabagñan, City of Legazpi; Bgy. 21 - Binanuahan West, City of Legazpi (corner only); Bgy. 55 - Estanza, City of Legazpi; Bgy. 58 - Buragwis, City of Legazpi; Bgy. 59 - Puro, City of Legazpi; Bgy. 61 - Maslog, City of Legazpi; Bgy. 62 - Homapon, City of Legazpi; Bgy. 63 - Mariawa, City of Legazpi
- **Bgy. 57 - Dap-dap** (5): Bgy. 22 - Binanuahan East, City of Legazpi; Bgy. 23 - Imperial Court Subd., City of Legazpi; Bgy. 24 - Rizal Street, City of Legazpi; Bgy. 27 - Victory Village South, City of Legazpi; Bgy. 58 - Buragwis, City of Legazpi
- **Bgy. 58 - Buragwis** (6): Bgy. 19 - Cabagñan, City of Legazpi (corner only); Bgy. 21 - Binanuahan West, City of Legazpi; Bgy. 22 - Binanuahan East, City of Legazpi; Bgy. 56 - Taysan, City of Legazpi; Bgy. 57 - Dap-dap, City of Legazpi; Bgy. 59 - Puro, City of Legazpi
- **Bgy. 59 - Puro** (4): Bgy. 56 - Taysan, City of Legazpi; Bgy. 58 - Buragwis, City of Legazpi; Bgy. 60 - Lamba, City of Legazpi; Bgy. 61 - Maslog, City of Legazpi
- **Bgy. 6 - Bañadero Pob.** (5): Bgy. 2 - Em's Barrio South, City of Legazpi; Bgy. 4 - Sagpon Pob., City of Legazpi; Bgy. 5 - Sagmin Pob., City of Legazpi; Bgy. 55 - Estanza, City of Legazpi; Bgy. 9 - Pinaric, City of Legazpi
- **Bgy. 60 - Lamba** (2): Bgy. 59 - Puro, City of Legazpi; Bgy. 61 - Maslog, City of Legazpi
- **Bgy. 61 - Maslog** (4): Bgy. 56 - Taysan, City of Legazpi; Bgy. 59 - Puro, City of Legazpi; Bgy. 60 - Lamba, City of Legazpi; Bgy. 62 - Homapon, City of Legazpi
- **Bgy. 62 - Homapon** (6): Bgy. 56 - Taysan, City of Legazpi; Bgy. 61 - Maslog, City of Legazpi; Bgy. 63 - Mariawa, City of Legazpi; Bgy. 64 - Bagacay, City of Legazpi; Bgy. 65 - Imalnod, City of Legazpi; Bgy. 66 - Banquerohan, City of Legazpi
- **Bgy. 63 - Mariawa** (6): Bgy. 55 - Estanza, City of Legazpi; Bgy. 56 - Taysan, City of Legazpi; Bgy. 62 - Homapon, City of Legazpi; Bgy. 65 - Imalnod, City of Legazpi; Gabawan, Daraga; Talahib, Daraga (outlines overlap)
- **Bgy. 64 - Bagacay** (2): Bgy. 62 - Homapon, City of Legazpi; Bgy. 66 - Banquerohan, City of Legazpi
- **Bgy. 65 - Imalnod** (7): Anislag, Daraga (outlines overlap); Bgy. 62 - Homapon, City of Legazpi; Bgy. 63 - Mariawa, City of Legazpi; Bgy. 66 - Banquerohan, City of Legazpi; Mayon, Daraga; Talahib, Daraga; Villahermosa, Daraga (corner only)
- **Bgy. 66 - Banquerohan** (8): Bgy. 62 - Homapon, City of Legazpi; Bgy. 64 - Bagacay, City of Legazpi; Bgy. 65 - Imalnod, City of Legazpi; Bgy. 67 - Bariis, City of Legazpi; Bgy. 68 - San Francisco, City of Legazpi; Bgy. 70 - Cagbacong, City of Legazpi (corner only); Mayon, Daraga (corner only); Villahermosa, Daraga
- **Bgy. 67 - Bariis** (4): Bgy. 66 - Banquerohan, City of Legazpi; Bgy. 68 - San Francisco, City of Legazpi (corner only); Bgy. 70 - Cagbacong, City of Legazpi; Villahermosa, Daraga (corner only)
- **Bgy. 68 - San Francisco** (4): Bgy. 66 - Banquerohan, City of Legazpi; Bgy. 67 - Bariis, City of Legazpi (corner only); Bgy. 69 - Buenavista, City of Legazpi; Bgy. 70 - Cagbacong, City of Legazpi
- **Bgy. 69 - Buenavista** (2): Bgy. 68 - San Francisco, City of Legazpi; Bgy. 70 - Cagbacong, City of Legazpi
- **Bgy. 7 - Baño** (8): Bgy. 10 - Cabugao, City of Legazpi; Bgy. 13 - Ilawod West Pob., City of Legazpi; Bgy. 14 - Ilawod Pob., City of Legazpi (corner only); Bgy. 16 - Kawit-East Washington Drive, City of Legazpi; Bgy. 17 - Rizal Street., Ilawod, City of Legazpi; Bgy. 5 - Sagmin Pob., City of Legazpi; Bgy. 8 - Bagumbayan, City of Legazpi; Bgy. 9 - Pinaric, City of Legazpi
- **Bgy. 70 - Cagbacong** (4): Bgy. 66 - Banquerohan, City of Legazpi (corner only); Bgy. 67 - Bariis, City of Legazpi; Bgy. 68 - San Francisco, City of Legazpi; Bgy. 69 - Buenavista, City of Legazpi
- **Bgy. 8 - Bagumbayan** (7): Bgy. 1 - Em's Barrio, City of Legazpi; Bgy. 16 - Kawit-East Washington Drive, City of Legazpi; Bgy. 3 - Em's Barrio East, City of Legazpi; Bgy. 4 - Sagpon Pob., City of Legazpi; Bgy. 40 - Cruzada, City of Legazpi; Bgy. 5 - Sagmin Pob., City of Legazpi; Bgy. 7 - Baño, City of Legazpi
- **Bgy. 9 - Pinaric** (6): Bgy. 10 - Cabugao, City of Legazpi; Bgy. 11 - Maoyod Pob., City of Legazpi; Bgy. 5 - Sagmin Pob., City of Legazpi; Bgy. 55 - Estanza, City of Legazpi; Bgy. 6 - Bañadero Pob., City of Legazpi; Bgy. 7 - Baño, City of Legazpi
