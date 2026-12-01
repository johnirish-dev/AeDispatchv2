"""Checks that the Python side is set up: the package imports and the pinned libraries load."""

import importlib
import sys
from pathlib import Path

import model

REQUIREMENTS = Path(__file__).resolve().parents[2] / "requirements.txt"


def pinned() -> dict[str, str]:
    pins = {}
    for line in REQUIREMENTS.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            name, version = line.split("==")
            pins[name.lower()] = version
    return pins


def test_package_imports():
    assert model.__version__


def test_python_version():
    assert sys.version_info[:2] >= (3, 13)


def test_approved_libraries_load_at_the_pinned_versions():
    from importlib.metadata import version

    pins = pinned()
    for dist, module in [("numpy", "numpy"), ("pandas", "pandas"), ("scikit-learn", "sklearn"), ("shapely", "shapely"), ("pytest", "pytest"), ("openpyxl", "openpyxl")]:
        importlib.import_module(module)
        assert version(dist) == pins[dist], dist
