import pytest

from model.tests.fixtures import write_xlsx
from model.xlsx import XlsxError, read_sheet


def test_reads_a_sheet_by_name_with_headers_as_keys(tmp_path):
    path = tmp_path / "book.xlsx"
    write_xlsx(path, {"First": [["a"], ["1"]], "Wanted": [[" Code ", "Count"], ["0500503001", 12], ["0500503002", None]]})
    rows = read_sheet(path, "Wanted")
    assert rows == [{"Code": "0500503001", "Count": "12"}, {"Code": "0500503002", "Count": None}]


def test_keeps_leading_zeros_and_text_exactly(tmp_path):
    path = tmp_path / "book.xlsx"
    write_xlsx(path, {"S": [["Name", "Code"], ["Market Area Pob. ", "0500503034"], ["Bañadero", "0500503006"]]})
    assert read_sheet(path, "S") == [
        {"Name": "Market Area Pob. ", "Code": "0500503034"},
        {"Name": "Bañadero", "Code": "0500503006"},
    ]


def test_repeated_column_names_are_an_error(tmp_path):
    path = tmp_path / "book.xlsx"
    write_xlsx(path, {"S": [["Name", "Name"], ["a", "b"]]})
    with pytest.raises(XlsxError, match="repeated"):
        read_sheet(path, "S")


def test_unknown_sheet_is_an_error(tmp_path):
    path = tmp_path / "book.xlsx"
    write_xlsx(path, {"S": [["Name"]]})
    with pytest.raises(XlsxError, match="No sheet named"):
        read_sheet(path, "2020 CPH")
