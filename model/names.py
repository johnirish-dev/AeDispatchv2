"""Matching barangay names to their PSGC code.

A name is compared by its key: accents removed, lower case, and everything that is
not a letter or a digit dropped. So "Bañadero", "BANADERO" and "Ba nadero" match, and
"Mi-isi", "Miisi" and "MI ISI" match. The TypeScript side (src/registry/names.ts) uses
the same rule; tests/fixtures/shared/names.csv keeps the two in step.

A name that does not match any barangay or listed alias is an error, never a guess.
"""

from __future__ import annotations

import csv
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

_NOT_ALNUM = re.compile(r"[^a-z0-9]")


def name_key(name: str) -> str:
    decomposed = unicodedata.normalize("NFD", name)
    without_marks = "".join(ch for ch in decomposed if not unicodedata.category(ch).startswith("M"))
    return _NOT_ALNUM.sub("", without_marks.lower())


class UnmappedNamesError(ValueError):
    """One or more names do not match any barangay. `names` lists all of them."""

    def __init__(self, names: list[str]):
        self.names = names
        shown = ", ".join(f'"{n}"' for n in names)
        super().__init__(f"{len(names)} name(s) do not match any barangay or alias: {shown}. Add them to the alias table if they are real.")


class NameTableError(ValueError):
    """The registry or alias table itself is inconsistent."""


@dataclass(frozen=True)
class Alias:
    alias: str
    psgc: str
    source: str


def load_aliases(path: str | Path) -> list[Alias]:
    with open(path, encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != ["alias", "psgc", "source"]:
            raise NameTableError(f"{path}: expected the columns alias,psgc,source, found {reader.fieldnames}")
        return [Alias(r["alias"], r["psgc"], r["source"]) for r in reader]


class NameMapper:
    """Maps names to PSGC codes using the official names and the alias table."""

    def __init__(self, official: dict[str, str], aliases: Iterable[Alias] = ()):
        """`official` maps PSGC -> official name."""
        self._by_key: dict[str, str] = {}
        problems = []
        for psgc, name in official.items():
            key = name_key(name)
            if not key:
                problems.append(f'official name "{name}" ({psgc}) has no letters or digits')
            elif key in self._by_key:
                problems.append(f'official names of {self._by_key[key]} and {psgc} have the same key "{key}"')
            else:
                self._by_key[key] = psgc
        for a in aliases:
            key = name_key(a.alias)
            if a.psgc not in official:
                problems.append(f'alias "{a.alias}" points to unknown PSGC {a.psgc}')
            elif not key:
                problems.append(f'alias "{a.alias}" has no letters or digits')
            elif key in self._by_key and self._by_key[key] != a.psgc:
                problems.append(f'alias "{a.alias}" ({a.psgc}) collides with the name of {self._by_key[key]}')
            else:
                self._by_key[key] = a.psgc
        if problems:
            raise NameTableError("The name table is inconsistent: " + "; ".join(problems))

    def lookup(self, name: str) -> str | None:
        key = name_key(name)
        return self._by_key.get(key) if key else None

    def map(self, name: str) -> str:
        psgc = self.lookup(name)
        if psgc is None:
            raise UnmappedNamesError([name])
        return psgc

    def map_all(self, names: Iterable[str]) -> list[str]:
        """Maps every name, or raises once with all the names that do not match."""
        names = list(names)
        found = [self.lookup(n) for n in names]
        missing = sorted({n for n, p in zip(names, found) if p is None})
        if missing:
            raise UnmappedNamesError(missing)
        return [p for p in found if p is not None]
