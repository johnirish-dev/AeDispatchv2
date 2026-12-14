"""Where the project's data files live."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
REGISTRY_DIR = DATA / "registry"

CENTROIDS = DATA / "daraga_barangay_centroids.csv"
BOUNDARIES = DATA / "bgysubmuns-municity-500503000.0.01.json"
CENSUS = DATA / "2020-census-total-popn-brgy_adm4_new-pcode.xlsx"

BARANGAYS = REGISTRY_DIR / "barangays.csv"
ALIASES = REGISTRY_DIR / "barangay_aliases.csv"
PUROK_COUNTS = REGISTRY_DIR / "barangay_puroks.csv"  # kept by hand
WEEK_CALENDAR = REGISTRY_DIR / "week_calendar.csv"

SYNTHETIC_DIR = DATA / "synthetic"
PRIVATE_DIR = DATA / "private"

WEATHER_DIR = DATA / "weather"
WEATHER_MANIFEST = WEATHER_DIR / "manifest.json"

ADJACENCY = REGISTRY_DIR / "barangay_adjacency.csv"
ADJACENCY_OVERRIDES = REGISTRY_DIR / "barangay_adjacency_overrides.csv"
ADJACENCY_REPORT = REGISTRY_DIR / "adjacency_check.md"

TOWNS = REGISTRY_DIR / "towns.csv"

MODELS_DIR = DATA / "models"
REPORTS_DIR = ROOT / "reports"
