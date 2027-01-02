# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary: the municipal health officer** of a town in Albay (Daraga and the City of Legazpi so far; nothing may assume a particular town). They use the officer app on a desktop or large screen, once a week and in short sessions, to see which barangays need a Search and Destroy first and to pass the list on to the barangay health workers (BHWs). The officer does not decide whether the workers go out. For a cluster the officer records whether the health office team visits, which happens only when necessary, mainly for the fogging eligibility inspection.

**Secondary, optional, not part of the evaluation claims:** BHWs (household survey records, visible only to officers and BHWs) and residents (a symptom check and the barangay risk level), both on phones designed at 360 px first.

## Product Purpose

Early-warning decision support for municipal dengue vector control. A risk model trained on barangay-week case history ranks the barangays; clusters (confirmed and possible) are listed by priority; the officer turns the week's list into a report for the health workers. Success is that the right barangays and puroks are searched before cases cluster, with the officer able to see why a barangay is listed. The thesis is evaluated by backtesting on real case history, with no pilot.

## Positioning

It ranks barangays from weekly case history and observed weather with a learned model, applies a cluster rule that needs exact purok counts, and keeps small counts hidden anywhere outside the health office. It works from one weekly case file, fully offline in what it serves (no outside fonts, tiles or scripts), and it only recommends: the health office decides.

## Operating Context

- Used in a health office on a normal desktop monitor, in daytime light (confirmed by the owner), in short weekly sessions. Sign-in is the first screen of that routine.
- The only input from the health office is the weekly case file (CSV: week, barangay, purok, cases). Weeks run Sunday to Saturday (provisional, taken from the provincial office's posted charts; to be confirmed with the office).
- Weather is observed ERA5 data, about five days behind, so a week's risk levels are ready only some days into the week.
- The officer's pages show exact counts (the health office's own data). Maps, exports, shared notices, the weekly report and resident views show a count below the minimum (default 3) as "fewer than 3".
- Real case data has been requested from both towns and has not arrived. Everything on screen is SYNTHETIC until it does; a display setting currently hides the SYNTHETIC label (owner decision), so numbers on screen must not be shown to anyone as real.
- Philippine setting: R.A. 10173 (Data Privacy Act) governs the data. Text is English; Filipino can be added later and is not built.

## Capabilities and Constraints

- Officer pages: Dashboard, Priority Queue, Cluster Map (hand-drawn SVG, no tiles), Weekly Report, Statistics, Import Cases, a page per barangay, sign-in. Optional BHW and resident modules.
- No individual locations, names or house-level points in any map or view; aggregated counts only. Residents see the barangay risk level only. Alerts never carry case counts or locations.
- Offline and self-hosted: no CDN, no remote fonts, icons, images or map tiles; no front-end framework or chart or map library; plain HTML, CSS and ES modules, with strings kept in one place.
- Undecided: the wording of the weekly report (copy and print are off until approved; English only), a "done" mark that is meant to come from the BHW app later, the exact morbidity-week definition, and the real-data checkpoint choices for the model.

## Brand Commitments

Name: AeDispatch. Logo with signal arcs, in the project's brand green family. Voice: plain and factual, in the health office's own words; risk is always a word as well as a colour (Low, Moderate, Elevated, High). Weather is shown as observed measurements, never sun or cloud pictures, so it cannot read as a forecast.

## Evidence on Hand

- Case data: none real yet. SYNTHETIC files exist for both towns (`data/synthetic/`), made up and labelled.
- Public boundary files for both towns (`data/`, MIT, attribution kept), PSA 2020 census populations, ERA5 weather stored per town, and three photos of the provincial health office's posted charts (not kept in the repository; their numbers must not be copied into project files).
- Absences to respect: no real case counts, no outbreak thresholds from the health offices yet, no user testing.

## Product Principles

1. The officer stays the decision maker: the app recommends and explains, and never assigns or caps work.
2. Show the reason beside every recommendation, and the word beside every colour.
3. Exact counts stay inside the health office; anything shared or public is masked.
4. Never present synthetic or estimated results as real.
5. Keep it a calm working tool for one short weekly routine, not a dashboard to watch.

## Accessibility & Inclusion

Semantic landmarks and one `h1` per page, labelled inputs, keyboard operable with a visible focus ring, contrast at least 4.5:1, usable at 200% zoom, motion kept minimal and switched off for reduced-motion settings. Charts have a text alternative and a hidden data table. Resident and BHW pages work at 360 px without horizontal scrolling; officer pages are for desktop and large screens only.
