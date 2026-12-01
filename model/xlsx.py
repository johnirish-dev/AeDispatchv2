"""Reads one sheet of an .xlsx workbook (pandas with openpyxl).

Returns the rows as dictionaries keyed by the header text (trimmed). Every value
comes back as text, exactly as stored, so codes such as "0500503001" keep their
leading zero and names keep any stray spaces; an empty cell comes back as None.
The loaders that use this check the values themselves.
"""

from __future__ import annotations

from pathlib import Path

import pandas as pd


class XlsxError(ValueError):
    """The workbook does not have the expected shape."""


def read_sheet(path: str | Path, sheet_name: str) -> list[dict[str, str | None]]:
    """The rows of one sheet as {header: text}. The first row is the header."""
    with pd.ExcelFile(path, engine="openpyxl") as book:
        if sheet_name not in book.sheet_names:
            raise XlsxError(f'No sheet named "{sheet_name}". Sheets: {book.sheet_names}')
        # header=None so pandas neither renames repeated headers nor guesses types;
        # dtype=str and na_filter=False keep every cell as its exact text ("" when empty).
        frame = pd.read_excel(book, sheet_name=sheet_name, header=None, dtype=str, na_filter=False)
    if frame.empty:
        raise XlsxError(f'Sheet "{sheet_name}" is empty.')

    header = {i: str(v).strip() for i, v in enumerate(frame.iloc[0]) if str(v).strip()}
    if len(set(header.values())) != len(header):
        raise XlsxError(f'Sheet "{sheet_name}" has repeated column names.')

    rows = []
    for values in frame.iloc[1:].itertuples(index=False, name=None):
        rows.append({name: (values[i] if values[i] != "" else None) for i, name in header.items()})
    return rows
