import ast
import hashlib
import json
import math
import socket
import urllib.parse
from datetime import date, timedelta

import pandas as pd
import pytest

from model import paths
from model.download_weather import ENDPOINT, node_id, plan, request_url
from model.registry import load_registry
from model.towns import load_towns
from model.week_calendar import WeekCalendar
from model.weather import (
    DAILY_VARIABLES, DEFAULT_LAGS, MODEL, MUNICIPAL_METHOD, TIMEZONE, WEATHER_AVAILABILITY_DELAY_WEEKS,
    WET_DAY_MM, StoredMunicipalWeather, StoredOpenMeteo, WeatherError, add_lags, average_daily, load_manifest, nearest_nodes, parse_daily, town_centre, weekly_weather,
)

CALENDAR = WeekCalendar.load(paths.WEEK_CALENDAR)
DARAGA, LEGAZPI = "0500503000", "0500506000"


def response(start="2026-11-16", values=None, days=14, timezone=TIMEZONE, units=None):
    """A made-up Open-Meteo-shaped response. `values` maps a variable to a list; the default is simple and predictable."""
    first = date.fromisoformat(start)
    time = [(first + timedelta(days=i)).isoformat() for i in range(days)]
    base = {
        "precipitation_sum": [float(i) for i in range(days)],
        "temperature_2m_mean": [25.0 + i * 0.1 for i in range(days)],
        "temperature_2m_min": [22.0] * days,
        "temperature_2m_max": [30.0] * days,
    }
    base.update(values or {})
    return {
        "latitude": 13.25, "longitude": 123.75, "elevation": 114.0, "timezone": timezone,
        "daily_units": units or {"precipitation_sum": "mm", "temperature_2m_mean": "°C", "temperature_2m_min": "°C", "temperature_2m_max": "°C"},
        "daily": {"time": time, **base},
    }


# ---- the stored files --------------------------------------------------------------------------------

@pytest.fixture(scope="module")
def manifest():
    return load_manifest()


def test_one_model_and_the_local_time_zone_are_recorded(manifest):
    assert manifest["model"] == MODEL == "era5"
    assert manifest["timezone"] == TIMEZONE == "Asia/Manila"
    assert {e["model"] for e in manifest["entries"]} == {MODEL}
    assert {e["timezone"] for e in manifest["entries"]} == {TIMEZONE}
    assert "CC BY 4.0" in manifest["licence"] and "Open-Meteo.com" in manifest["attribution"]
    assert manifest["date_fetched_utc"].startswith("2026-12-02")


def test_every_stored_series_is_complete_from_2019(manifest):
    for series in ("main", "north", "south"):
        daily = StoredOpenMeteo(series).daily()
        assert daily["date"].iloc[0] == "2019-01-01"
        assert (pd.to_datetime(daily["date"]).diff().dropna() == pd.Timedelta(days=1)).all()
        assert daily.notna().all().all()
        assert len(daily) == next(e for e in manifest["entries"] if e["id"] == series)["days"] == 2887


def test_the_municipal_series_is_complete_from_2019(manifest):
    daily = StoredMunicipalWeather(DARAGA).daily()
    assert daily["date"].iloc[0] == "2019-01-01"
    days = pd.to_datetime(daily["date"])
    assert (days.diff().dropna() == pd.Timedelta(days=1)).all()
    assert daily.notna().all().all()
    assert daily["date"].iloc[-1] == next(e for e in manifest["entries"] if e["id"] == "main")["last_date_available"] == "2026-11-26"


def test_values_are_plausible_for_daraga():
    daily = StoredMunicipalWeather(DARAGA).daily()
    assert daily["precip_mm"].between(0, 600).all()
    assert daily["tmean_c"].between(15, 35).all()
    assert (daily["tmin_c"] <= daily["tmean_c"]).all() and (daily["tmean_c"] <= daily["tmax_c"]).all()
    assert 1500 < daily["precip_mm"].sum() / (len(daily) / 365.25) < 5000  # yearly rain in mm: a wide sanity band


def test_every_series_records_what_was_asked_and_what_came_back(manifest):
    for e in manifest["entries"]:
        assert e["request_url"].startswith(ENDPOINT) and "models=era5" in e["request_url"] and "Asia%2FManila" in e["request_url"]
        assert abs(e["returned_lat"] - e["requested_lat"]) < 0.25 and abs(e["returned_lon"] - e["requested_lon"]) < 0.25
        assert e["returned_elevation_m"] is not None
    main = next(e for e in manifest["entries"] if e["id"] == "main")
    assert (main["requested_lat"], main["requested_lon"]) == (13.1308, 123.7031)


def test_a_changed_file_is_detected(manifest, tmp_path):
    target = tmp_path / "weather"
    (target / "raw").mkdir(parents=True)
    for e in manifest["entries"]:
        (target / e["file"]).write_bytes((paths.WEATHER_DIR / e["file"]).read_bytes())
    (target / "manifest.json").write_text((paths.WEATHER_MANIFEST).read_text(encoding="utf-8"), encoding="utf-8")
    assert load_manifest(target / "manifest.json")["model"] == MODEL
    victim = target / manifest["entries"][0]["file"]
    victim.write_bytes(victim.read_bytes().replace(b"13.25", b"13.26", 1))
    with pytest.raises(WeatherError, match="SHA-256"):
        load_manifest(target / "manifest.json")


def test_a_mixed_model_manifest_is_refused(manifest, tmp_path):
    bad = json.loads(json.dumps(manifest))
    bad["entries"][1]["model"] = "era5_land"
    path = paths.WEATHER_DIR / "_mixed_model_test.json"
    path.write_text(json.dumps(bad), encoding="utf-8")
    try:
        with pytest.raises(WeatherError, match="differs from the manifest model"):
            load_manifest(path)
    finally:
        path.unlink()


# ---- parsing --------------------------------------------------------------------------------------

def test_days_the_archive_does_not_have_yet_are_dropped_from_the_end():
    info = response(days=10)
    for v in DAILY_VARIABLES:
        info["daily"][v][-3:] = [None, None, None]
    daily = parse_daily(info)
    assert len(daily) == 7 and daily["date"].iloc[-1] == "2026-11-22"


def test_a_missing_value_inside_the_series_is_an_error():
    info = response(days=10)
    info["daily"]["precipitation_sum"][4] = None
    with pytest.raises(WeatherError, match="missing or not a number"):
        parse_daily(info)


def test_a_gap_in_the_dates_is_an_error():
    info = response(days=10)
    del info["daily"]["time"][3]
    for v in DAILY_VARIABLES:
        del info["daily"][v][3]
    with pytest.raises(WeatherError, match="expected 2026-11-19"):
        parse_daily(info)


def test_wrong_time_zone_units_or_variables_are_refused():
    with pytest.raises(WeatherError, match="time zone"):
        parse_daily(response(timezone="GMT"))
    with pytest.raises(WeatherError, match="units"):
        parse_daily(response(units={"precipitation_sum": "inch", "temperature_2m_mean": "°C", "temperature_2m_min": "°C", "temperature_2m_max": "°C"}))
    info = response()
    del info["daily"]["temperature_2m_min"]
    with pytest.raises(WeatherError, match="missing variable"):
        parse_daily(info)


# ---- weekly values ----------------------------------------------------------------------------------

def daily_frame(start, days, rain, tmean=26.0, tmin=23.0, tmax=31.0):
    first = date.fromisoformat(start)
    return pd.DataFrame({
        "date": [(first + timedelta(days=i)).isoformat() for i in range(days)],
        "precip_mm": rain, "tmean_c": [tmean + i * 0.5 for i in range(days)],
        "tmin_c": [tmin + (i % 2) for i in range(days)], "tmax_c": [tmax - (i % 3) for i in range(days)],
    })


def test_weekly_values_for_a_hand_checked_week():
    # 2026-11-23 (Monday) to 2026-11-29 is week 2026-W48; rain by day: 0, 0.9, 1.0, 2.5, 0, 10, 0.2
    daily = daily_frame("2026-11-23", 7, [0.0, 0.9, 1.0, 2.5, 0.0, 10.0, 0.2])
    w = weekly_weather(daily, CALENDAR).iloc[0]
    assert w["week_label"] == "2026-W48"
    assert math.isclose(w["precip_total_mm"], 14.6)
    assert w["wet_days"] == 3  # 1.0, 2.5 and 10.0: a wet day is 1 mm or more
    assert w["precip_max_day_mm"] == 10.0
    assert math.isclose(w["tmean_c"], 26.0 + 0.5 * 3)
    assert w["tmin_c"] == 23.0 and w["tmax_c"] == 31.0
    assert w["available_week"] == "2026-W49"  # 1 week after, PROVISIONAL


def test_the_wet_day_limit_is_a_setting():
    daily = daily_frame("2026-11-23", 7, [0.0, 0.9, 1.0, 2.5, 0.0, 10.0, 0.2])
    assert WET_DAY_MM == 1.0
    assert weekly_weather(daily, CALENDAR, wet_day_mm=0.1).iloc[0]["wet_days"] == 5
    assert weekly_weather(daily, CALENDAR, wet_day_mm=5.0).iloc[0]["wet_days"] == 1


def test_partial_weeks_at_either_end_are_left_out():
    # Thursday 2026-11-19 to Thursday 2026-11-26: only week 2026-W47 (11-16 to 11-22 needs 11-16, so it is partial too)
    daily = daily_frame("2026-11-19", 8, [1.0] * 8)
    assert weekly_weather(daily, CALENDAR).empty
    daily = daily_frame("2026-11-16", 15, [1.0] * 15)  # Mon 11-16 to Mon 11-30: W47 and W48 complete, W49 has one day
    assert weekly_weather(daily, CALENDAR)["week_label"].tolist() == ["2026-W47", "2026-W48"]


def test_the_availability_delay_is_one_week_and_a_setting():
    assert WEATHER_AVAILABILITY_DELAY_WEEKS == 1
    daily = daily_frame("2026-12-21", 7, [0.0] * 7)  # 2026-W52
    assert weekly_weather(daily, CALENDAR).iloc[0]["available_week"] == "2026-W53"  # 2026 has 53 weeks
    assert weekly_weather(daily, CALENDAR, availability_delay_weeks=2).iloc[0]["available_week"] == "2027-W01"


def test_the_real_weekly_table_is_complete_and_ends_before_the_last_day():
    daily = StoredMunicipalWeather(DARAGA).daily()
    weekly = weekly_weather(daily, CALENDAR)
    # 2019-W01 starts on Monday 2018-12-31 but the download starts on 2019-01-01, so that week is partial and left out
    assert weekly["week_label"].iloc[0] == "2019-W02"
    first = CALENDAR.index("2019-W02")
    assert weekly["week_label"].tolist() == [w.label for w in CALENDAR.weeks[first : first + len(weekly)]]  # no gaps
    last_week = CALENDAR.week(weekly["week_label"].iloc[-1])
    assert last_week.end <= date.fromisoformat(daily["date"].iloc[-1])
    assert weekly.drop(columns=["week_label", "available_week"]).notna().all().all()


# ---- the municipal series: the average of two grid cells --------------------------------------------

def test_the_municipal_series_is_the_average_of_main_and_south_for_every_variable():
    main, south, municipal = StoredOpenMeteo("main").daily(), StoredOpenMeteo("south").daily(), StoredMunicipalWeather(DARAGA).daily()
    assert municipal["date"].tolist() == main["date"].tolist() == south["date"].tolist()
    for column in ("precip_mm", "tmean_c", "tmin_c", "tmax_c"):  # min and max are the average of the cells' min and max
        expected = (main[column] + south[column]) / 2
        assert (municipal[column] - expected).abs().max() < 1e-5, column
    assert municipal["tmin_c"].iloc[0] == (main["tmin_c"].iloc[0] + south["tmin_c"].iloc[0]) / 2


def test_both_raw_series_are_kept_and_the_method_is_recorded(manifest):
    assert {e["id"] for e in manifest["entries"]} >= {"main", "south", "north"}
    assert manifest["municipal_method"] == MUNICIPAL_METHOD
    assert "Equal-weight average" in MUNICIPAL_METHOD and "minimum and maximum" in MUNICIPAL_METHOD
    assert {code: s["components"] for code, s in manifest["town_series"].items()} == {DARAGA: ["main", "south"], LEGAZPI: ["main", "south"]}


def test_each_town_uses_the_two_grid_cells_nearest_its_centre(manifest):
    registry = load_registry(paths.BARANGAYS)
    entries = {e["id"]: e for e in manifest["entries"]}
    assert town_centre(registry, DARAGA) == pytest.approx((13.1308, 123.7031), abs=1e-4)
    for code, series in manifest["town_series"].items():
        cells = {(entries[c]["returned_lat"], entries[c]["returned_lon"]) for c in series["components"]}
        assert cells == set(nearest_nodes(*town_centre(registry, code))) == {(13.25, 123.75), (13.0, 123.75)}


def test_daraga_and_legazpi_have_identical_weather():
    assert StoredMunicipalWeather(DARAGA).daily().equals(StoredMunicipalWeather(LEGAZPI).daily())


def test_a_town_without_stored_weather_says_which_cells_it_needs():
    with pytest.raises(WeatherError, match="no registered|no barangays"):
        StoredMunicipalWeather("0500501000")


def test_the_nearest_grid_cells():
    assert nearest_nodes(13.1308, 123.7031) == [(13.25, 123.75), (13.0, 123.75)]
    assert nearest_nodes(13.02, 123.52) == [(13.0, 123.5), (13.0, 123.75)]


def test_only_cells_nobody_has_are_planned_for_download(manifest):
    registry, towns = load_registry(paths.BARANGAYS), load_towns()
    series, missing = plan(manifest, registry, towns)
    assert missing == [] and series == {DARAGA: ["main", "south"], LEGAZPI: ["main", "south"]}
    only_main = {**manifest, "entries": [e for e in manifest["entries"] if e["id"] == "main"], "town_series": {}}
    series, missing = plan(only_main, registry, towns)
    assert series == {} and missing == [(13.0, 123.75)]  # asked once, although both towns need it
    assert node_id(missing[0]) == "cell_13.00_123.75"


def test_averaging_is_by_hand_correct_and_needs_the_same_days():
    a = daily_frame("2026-11-02", 3, [0.0, 4.0, 10.0], tmean=26.0, tmin=23.0, tmax=31.0)
    b = daily_frame("2026-11-02", 3, [2.0, 0.0, 20.0], tmean=28.0, tmin=21.0, tmax=33.0)
    avg = average_daily([a, b])
    assert avg["precip_mm"].tolist() == [1.0, 2.0, 15.0]
    assert avg["tmean_c"].tolist() == [27.0, 27.5, 28.0]
    assert avg["tmin_c"].tolist() == [22.0, 23.0, 22.0]  # (23+21)/2, (24+22)/2, (23+21)/2: the helper adds 1 on odd days
    assert avg["tmax_c"].tolist() == [32.0, 31.0, 30.0]
    with pytest.raises(WeatherError, match="exactly the same days"):
        average_daily([a, b.iloc[1:].reset_index(drop=True)])


def test_wet_days_are_counted_on_the_averaged_rain():
    one_cell = daily_frame("2026-11-23", 7, [1.6, 0, 0, 0, 0, 0, 0])
    other = daily_frame("2026-11-23", 7, [0.0] * 7)
    assert weekly_weather(one_cell, CALENDAR).iloc[0]["wet_days"] == 1
    assert weekly_weather(average_daily([one_cell, other]), CALENDAR).iloc[0]["wet_days"] == 0  # 0.8 mm average is not a wet day


def test_a_manifest_that_changes_the_town_series_is_refused(manifest):
    def north_for_south(m):
        m["town_series"][DARAGA]["components"] = ["main", "north"]  # the same grid cell twice

    for change, message in [
        (north_for_south, "two nearest its centre"),
        (lambda m: m["town_series"][DARAGA].update(components=["main"]), "expected 2 stored series"),
        (lambda m: m.update(municipal_method="average of everything"), "method"),
        (lambda m: m.pop("town_series"), "does not define"),
        (lambda m: m["town_series"].update({"0500501000": {"components": ["main", "south"]}}), "not in the registry"),
    ]:
        bad = json.loads(json.dumps(manifest))
        change(bad)
        path = paths.WEATHER_DIR / "_town_series_test.json"
        path.write_text(json.dumps(bad), encoding="utf-8")
        try:
            with pytest.raises(WeatherError, match=message):
                load_manifest(path)
        finally:
            path.unlink()


# ---- lags -------------------------------------------------------------------------------------------

def test_a_lag_is_the_value_from_k_calendar_weeks_earlier():
    daily = daily_frame("2025-12-01", 7 * 8, [float(i // 7) for i in range(56)])  # rain 7*w mm in week w: 0, 7, 14, ...
    weekly = weekly_weather(daily, CALENDAR)
    lagged = add_lags(weekly, CALENDAR, lags=(1, 2, 3))
    by = lagged.set_index("week_label")
    # 2026-W01 follows 2025-W52; week 2025-W49 starts 2025-12-01
    assert by.loc["2025-W52", "precip_total_mm_lag1"] == by.loc["2025-W51", "precip_total_mm"]
    assert by.loc["2026-W01", "precip_total_mm_lag1"] == by.loc["2025-W52", "precip_total_mm"]  # across the year end
    assert by.loc["2026-W02", "precip_total_mm_lag3"] == by.loc["2025-W51", "precip_total_mm"]
    assert math.isnan(by.loc["2025-W49", "precip_total_mm_lag1"])  # the week before the table starts


def test_lags_across_week_53():
    daily = daily_frame("2026-12-14", 7 * 4, [float(i // 7) for i in range(28)])  # 2026-W51 to 2027-W02
    by = add_lags(weekly_weather(daily, CALENDAR), CALENDAR, lags=(1,)).set_index("week_label")
    assert by.loc["2027-W01", "precip_total_mm_lag1"] == by.loc["2026-W53", "precip_total_mm"]


def test_a_lag_never_uses_the_same_week_or_later():
    daily = daily_frame("2026-01-05", 7 * 20, [float(i // 7 + 1) for i in range(140)])
    weekly = weekly_weather(daily, CALENDAR)
    lagged = add_lags(weekly, CALENDAR, lags=DEFAULT_LAGS)
    changed = weekly.copy()
    changed.loc[changed["week_label"] == changed["week_label"].iloc[10], "precip_total_mm"] = 9999.0
    relagged = add_lags(changed, CALENDAR, lags=DEFAULT_LAGS)
    # changing week 10 must not change any value in weeks 0 to 10 (a lag looks only backwards) ...
    cols = [c for c in lagged.columns if "_lag" in c]
    pd.testing.assert_frame_equal(lagged.loc[:10, cols], relagged.loc[:10, cols])
    # ... and does change the lag columns of the weeks after it
    assert relagged.loc[11, "precip_total_mm_lag1"] == 9999.0


def test_a_lag_below_one_is_refused():
    with pytest.raises(ValueError):
        add_lags(pd.DataFrame({"week_label": ["2026-W01"], "precip_total_mm": [1.0]}), CALENDAR, lags=(0,), values=["precip_total_mm"])


# ---- the download request and the no-network rule -----------------------------------------------

def test_the_request_asks_for_one_model_and_the_local_time_zone():
    query = urllib.parse.parse_qs(urllib.parse.urlparse(request_url(13.1308, 123.7031, "2019-01-01", "2026-12-01")).query)
    assert query["models"] == ["era5"] and query["timezone"] == ["Asia/Manila"]
    assert query["daily"] == [",".join(DAILY_VARIABLES)]
    assert set(query) == {"latitude", "longitude", "start_date", "end_date", "daily", "timezone", "models"}  # nothing else is sent


def test_only_the_download_script_imports_network_code():
    network = {"urllib", "http", "socket", "ssl", "requests", "httpx", "ftplib", "smtplib", "aiohttp", "asyncio"}
    offenders = []
    for file in sorted(paths.ROOT.glob("model/*.py")):
        if file.name == "download_weather.py":
            continue
        for node in ast.walk(ast.parse(file.read_text(encoding="utf-8"))):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or ""] if isinstance(node, ast.ImportFrom) else []
            offenders += [f"{file.name}: {n}" for n in names if n.split(".")[0] in network]
    assert offenders == []


def test_the_tests_cannot_reach_the_network():
    with pytest.raises(RuntimeError, match="must not use the network"):
        socket.create_connection(("example.com", 80))


def test_sha256_of_the_stored_files_is_checked_on_every_load(manifest):
    for e in manifest["entries"]:
        assert hashlib.sha256((paths.WEATHER_DIR / e["file"]).read_bytes()).hexdigest() == e["sha256"]
