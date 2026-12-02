# Barangay neighbours: please check this list

Neighbours are worked out from the simplified barangay outlines in `data/bgysubmuns-municity-500503000.0.01.json`. Two barangays are neighbours if their outlines are **at most 100 m apart** (touching at a single corner counts). The tolerance is **PROVISIONAL** until this list has been checked. To change a single pair, add a line to `barangay_adjacency_overrides.csv` (action add or remove, with a reason) and rebuild.

## Why a tolerance is needed

The outlines have about 7 corner points each. Compared with each barangay's true area, the simplified area is between 61% and 140% of the truth, and only 67% are within 5 percent. Dividing the area difference by the perimeter gives a rough size of how far a border moved: median 10 m, 90th percentile 34 m, largest 65 m. Two neighbouring borders can each move, so a gap of up to about 100 m can be an artefact of the simplification. The largest errors are in the crowded town centre (for example Sipi, Kimantong, Maroroy). This is a rough estimate, not a measurement.

## Summary

- Barangays: 54. Neighbour pairs: 137 (127 share an edge, 8 touch at a corner only, 2 are a short gap apart, 0 added by override).
- Touching means a gap under 0.5 m: the file's corner points are only good to about that.
- Neighbours per barangay: 2 neighbours: 2 barangays, 3 neighbours: 6 barangays, 4 neighbours: 16 barangays, 5 neighbours: 10 barangays, 6 neighbours: 8 barangays, 7 neighbours: 8 barangays, 8 neighbours: 3 barangays, 10 neighbours: 1 barangay.
- Barangays with no neighbour: 0. Connected groups: 1 (sizes [54]).
- Overrides applied: 0.
- Largest overlap between two outlines that touch: 0 square metres (San Ramon and Villahermosa).

## How many pairs at other tolerances

| Tolerance (m) | Neighbour pairs |
|---|---|
| 0 | 135 |
| 25 | 135 |
| 50 | 135 |
| 100 (used) | 137 |
| 150 | 140 |
| 250 | 149 |

## Pairs to check: accepted although the outlines do not touch (2)

| Barangay | Barangay | Gap (m) |
|---|---|---|
| Kimantong | Market Area Pob. | 87.7 |
| San Roque | Sipi | 52.2 |

## Pairs to check: left out, between 100 m and 300 m apart (13)

| Barangay | Barangay | Gap (m) |
|---|---|---|
| Market Area Pob. | Sipi | 102 |
| Bagumbayan | Kimantong | 139 |
| Balinad | San Roque | 149 |
| Ilawod Area Pob. | Maroroy | 170 |
| Maroroy | San Roque | 181 |
| Binitayan | Market Area Pob. | 183 |
| Kimantong | Kiwalo | 190 |
| Balinad | Sipi | 212 |
| Bañag | Kilicao | 225 |
| Sagpon | Tagas | 230 |
| Bagumbayan | Peñafrancia | 240 |
| Tabon-tabon | Talahib | 247 |
| Binitayan | San Roque | 258 |

## Pairs to check: touch at a single corner only (8)

| Barangay | Barangay |
|---|---|
| Anislag | San Ramon |
| Balinad | Lacag |
| Bascaran | Gapo |
| Burgos | Kinawitan |
| Burgos | Tabon-tabon |
| Gapo | Pandan |
| Mabini | Maopi |
| Maopi | Mayon |

## Neighbours of each barangay

- **Alcala** (4): Bañadero; Kilicao; Malobago; Matnog
- **Alobo** (4): Burgos; Gapo; Inarado; Mabini
- **Anislag** (5): Maopi; Mayon; Namantao; San Ramon (corner only); Talahib
- **Bagumbayan** (4): Ilawod Area Pob.; Kiwalo; Sagpon; Sipi
- **Balinad** (8): Dela Paz; Dinoronan; Gapo; Kidaco; Kimantong; Lacag (corner only); Pandan; Peñafrancia
- **Bascaran** (6): Burgos; Gabawan; Gapo (corner only); Namantao; Tabon-tabon; Talahib
- **Bañadero** (6): Alcala; Budiao; Busay; Malobago; Matnog; Mi-isi
- **Bañag** (7): Binitayan; Cullat; Kidaco; Malobago; Market Area Pob.; Maroroy; San Roque
- **Bigao** (4): San Rafael; San Ramon; San Vicente Grande; Villahermosa
- **Binitayan** (5): Bañag; Kilicao; Malobago; Maroroy; Tagas
- **Bongalon** (4): Busay; Cullat; Kidaco; Pandan
- **Budiao** (5): Bañadero; Busay; Malabog; Mi-isi; Salvacion
- **Burgos** (8): Alobo; Bascaran; Gapo; Kinawitan (corner only); Mabini; Maopi; Namantao; Tabon-tabon (corner only)
- **Busay** (7): Bañadero; Bongalon; Budiao; Cullat; Malabog; Malobago; Pandan
- **Canarom** (3): Nabasan; San Rafael; San Ramon
- **Cullat** (5): Bañag; Bongalon; Busay; Kidaco; Malobago
- **Dela Paz** (3): Balinad; Dinoronan; Gapo
- **Dinoronan** (5): Balinad; Dela Paz; Gapo; Peñafrancia; Tabon-tabon
- **Gabawan** (5): Bascaran; Kiwalo; Peñafrancia; Tabon-tabon; Talahib
- **Gapo** (10): Alobo; Balinad; Bascaran (corner only); Burgos; Dela Paz; Dinoronan; Inarado; Lacag; Pandan (corner only); Tabon-tabon
- **Ibaugan** (2): Nabasan; San Vicente Grande
- **Ilawod Area Pob.** (6): Bagumbayan; Kimantong; Market Area Pob.; Sagpon; San Roque; Sipi
- **Inarado** (3): Alobo; Gapo; Lacag
- **Kidaco** (7): Balinad; Bañag; Bongalon; Cullat; Kimantong; Pandan; San Roque
- **Kilicao** (4): Alcala; Binitayan; Malobago; Tagas
- **Kimantong** (7): Balinad; Ilawod Area Pob.; Kidaco; Market Area Pob. (87.7 m apart); Peñafrancia; San Roque; Sipi
- **Kinawitan** (4): Burgos (corner only); Mabini; Maopi; San Vicente Pequeño
- **Kiwalo** (4): Bagumbayan; Gabawan; Peñafrancia; Sipi
- **Lacag** (6): Balinad (corner only); Gapo; Inarado; Malabog; Pandan; Salvacion
- **Mabini** (4): Alobo; Burgos; Kinawitan; Maopi (corner only)
- **Malabog** (5): Budiao; Busay; Lacag; Pandan; Salvacion
- **Malobago** (7): Alcala; Bañadero; Bañag; Binitayan; Busay; Cullat; Kilicao
- **Maopi** (8): Anislag; Burgos; Kinawitan; Mabini (corner only); Mayon (corner only); Namantao; San Ramon; San Vicente Pequeño
- **Market Area Pob.** (6): Bañag; Ilawod Area Pob.; Kimantong (87.7 m apart); Maroroy; Sagpon; San Roque
- **Maroroy** (5): Bañag; Binitayan; Market Area Pob.; Sagpon; Tagas
- **Matnog** (3): Alcala; Bañadero; Mi-isi
- **Mayon** (4): Anislag; Maopi (corner only); San Ramon; Villahermosa
- **Mi-isi** (4): Bañadero; Budiao; Matnog; Salvacion
- **Nabasan** (4): Canarom; Ibaugan; San Rafael; San Vicente Grande
- **Namantao** (5): Anislag; Bascaran; Burgos; Maopi; Talahib
- **Pandan** (7): Balinad; Bongalon; Busay; Gapo (corner only); Kidaco; Lacag; Malabog
- **Peñafrancia** (7): Balinad; Dinoronan; Gabawan; Kimantong; Kiwalo; Sipi; Tabon-tabon
- **Sagpon** (4): Bagumbayan; Ilawod Area Pob.; Market Area Pob.; Maroroy
- **Salvacion** (4): Budiao; Lacag; Malabog; Mi-isi
- **San Rafael** (5): Bigao; Canarom; Nabasan; San Ramon; San Vicente Grande
- **San Ramon** (7): Anislag (corner only); Bigao; Canarom; Maopi; Mayon; San Rafael; Villahermosa
- **San Roque** (6): Bañag; Ilawod Area Pob.; Kidaco; Kimantong; Market Area Pob.; Sipi (52.2 m apart)
- **San Vicente Grande** (4): Bigao; Ibaugan; Nabasan; San Rafael
- **San Vicente Pequeño** (2): Kinawitan; Maopi
- **Sipi** (6): Bagumbayan; Ilawod Area Pob.; Kimantong; Kiwalo; Peñafrancia; San Roque (52.2 m apart)
- **Tabon-tabon** (6): Bascaran; Burgos (corner only); Dinoronan; Gabawan; Gapo; Peñafrancia
- **Tagas** (3): Binitayan; Kilicao; Maroroy
- **Talahib** (4): Anislag; Bascaran; Gabawan; Namantao
- **Villahermosa** (3): Bigao; Mayon; San Ramon
