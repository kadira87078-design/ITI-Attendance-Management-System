#!/usr/bin/env python3
"""Creates sample eSSL attendance workbooks.

Layouts (ALL synthetic -- no real eSSL export workbook was available, so none
of these claim real-machine compatibility):

    daily               Phase 1 sample: one aggregated row per student/day
                        with In Time / Out Time columns.
    punches             Phase 2 sample (--punches): one row per machine punch
                        in In/Out columns, including a single-punch row.
    punches-direction   Phase 3 synthetic: one row per punch with a single
                        Punch Time column and an explicit Direction column.
    datetime-direction  Phase 3 synthetic: a combined Punch Date Time column
                        plus Direction, using alternate header aliases
                        (Employee Code / Name).
    title-rows          Phase 3 synthetic: title and blank rows before the
                        header, plus a repeated header row mid-sheet.

The workbooks contain dummy records only. Student names are informational; the
sync program and backend match students by Machine User ID (deviceUserId) or,
as a fallback, roll number.

Usage:
    python generate_sample_excel.py [--output sample_attendance.xlsx]
    python generate_sample_excel.py --punches [--output sample_punches.xlsx]
    python generate_sample_excel.py --layout punches-direction
"""

from __future__ import annotations

import argparse
from datetime import date, datetime, time
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

HEADERS = [
    "Machine User ID",
    "Student Name",
    "Attendance Date",
    "In Time",
    "Out Time",
]

# Two students are identified by deviceUserId (ESSL-1001/1002) and one by roll
# number (ITI2024003) to demonstrate the safe fallback mapping.
ROWS = [
    ("ESSL-1001", "Aarav Sharma", date(2026, 12, 1), time(9, 2), time(16, 45)),
    ("ESSL-1001", "Aarav Sharma", date(2026, 12, 2), time(9, 10), time(16, 30)),
    ("ESSL-1002", "Diya Patel", date(2026, 12, 1), time(8, 58), time(16, 50)),
    ("ESSL-1002", "Diya Patel", date(2026, 12, 2), time(9, 25), time(16, 40)),
    ("ITI2024003", "Kabir Singh", date(2026, 12, 1), time(9, 5), time(16, 35)),
    ("ITI2024003", "Kabir Singh", date(2026, 12, 2), time(9, 0), time(16, 20)),
]

# One row per punch, as exported by machines that log every finger punch.
# ESSL-1001: 4 punches -> In 09:01, Out 17:05. ESSL-1002: 2 punches.
# ITI2024003: one punch only -> In 09:00, no invented Out Time.
PUNCH_ROWS = [
    ("ESSL-1001", "Aarav Sharma", date(2026, 12, 3), time(9, 1), None),
    ("ESSL-1001", "Aarav Sharma", date(2026, 12, 3), None, time(12, 30)),
    ("ESSL-1001", "Aarav Sharma", date(2026, 12, 3), time(13, 10), None),
    ("ESSL-1001", "Aarav Sharma", date(2026, 12, 3), None, time(17, 5)),
    ("ESSL-1002", "Diya Patel", date(2026, 12, 3), time(8, 55), None),
    ("ESSL-1002", "Diya Patel", date(2026, 12, 3), None, time(16, 50)),
    ("ITI2024003", "Kabir Singh", date(2026, 12, 3), time(9, 0), None),
]


# Phase 3 synthetic layout: single Punch Time + explicit Direction per row.
DIRECTION_HEADERS = [
    "Machine User ID",
    "Student Name",
    "Attendance Date",
    "Punch Time",
    "Direction",
]
DIRECTION_ROWS = [
    ("ESSL-1001", "Aarav Sharma", date(2026, 12, 4), time(9, 1, 30), "IN"),
    ("ESSL-1001", "Aarav Sharma", date(2026, 12, 4), time(12, 30), "OUT"),
    ("ESSL-1001", "Aarav Sharma", date(2026, 12, 4), time(13, 10), "IN"),
    ("ESSL-1001", "Aarav Sharma", date(2026, 12, 4), time(17, 5), "OUT"),
    ("ESSL-1002", "Diya Patel", date(2026, 12, 4), time(8, 55), "IN"),
    ("ESSL-1002", "Diya Patel", date(2026, 12, 4), time(16, 50), "OUT"),
    ("ITI2024003", "Kabir Singh", date(2026, 12, 4), time(9, 0), "IN"),
]

# Phase 3 synthetic layout: combined date+time cell + alternate aliases.
DATETIME_HEADERS = ["Employee Code", "Name", "Punch Date Time", "Direction"]
DATETIME_ROWS = [
    ("ESSL-1001", "Aarav Sharma", datetime(2026, 12, 4, 9, 1, 30), "IN"),
    ("ESSL-1001", "Aarav Sharma", datetime(2026, 12, 4, 17, 5), "OUT"),
    ("ITI2024003", "Kabir Singh", datetime(2026, 12, 4, 9, 0), "IN"),
]

LAYOUTS = {
    "daily": ("sample_attendance.xlsx", HEADERS, ROWS),
    "punches": ("sample_punches.xlsx", HEADERS, PUNCH_ROWS),
    "punches-direction": (
        "sample_punches_direction.xlsx",
        DIRECTION_HEADERS,
        DIRECTION_ROWS,
    ),
    "datetime-direction": (
        "sample_datetime_direction.xlsx",
        DATETIME_HEADERS,
        DATETIME_ROWS,
    ),
    "title-rows": ("sample_title_rows.xlsx", HEADERS, ROWS),
}


def _style_header_row(sheet, row_number: int) -> None:
    for cell in sheet[row_number]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2563EB")


def build_workbook(
    output: Path,
    rows: list[tuple],
    headers: list[str] | None = None,
    title_rows: bool = False,
) -> None:
    headers = headers or HEADERS
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Attendance"

    header_row = 1
    if title_rows:
        # Synthetic preamble: a title row and a blank row before the header,
        # plus a repeated header row halfway through the data below.
        sheet.append(["SYNTHETIC SAMPLE -- title rows before the header"])
        sheet.append([])
        header_row = 3

    sheet.append(headers)
    _style_header_row(sheet, header_row)
    data_start = header_row + 1

    midpoint = max(1, len(rows) // 2)
    for position, row in enumerate(rows, start=1):
        sheet.append(list(row))
        if title_rows and position == midpoint:
            sheet.append([])
            sheet.append(headers)
            _style_header_row(sheet, sheet.max_row)

    last_row = sheet.max_row
    for name in ("Attendance Date", "Date", "Punch Date"):
        if name in headers:
            column = headers.index(name) + 1
            for row_number in range(data_start, last_row + 1):
                sheet.cell(row=row_number, column=column).number_format = "yyyy-mm-dd"
    for name in ("In Time", "Out Time", "Punch Time"):
        if name in headers:
            column = headers.index(name) + 1
            for row_number in range(data_start, last_row + 1):
                sheet.cell(row=row_number, column=column).number_format = "hh:mm:ss"
    if "Punch Date Time" in headers:
        column = headers.index("Punch Date Time") + 1
        for row_number in range(data_start, last_row + 1):
            sheet.cell(
                row=row_number, column=column
            ).number_format = "yyyy-mm-dd hh:mm:ss"

    widths = [20, 24, 18, 20, 12]
    for index, width in enumerate(widths[: len(headers)], start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width

    sheet.freeze_panes = f"A{header_row + 1}"
    output.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(output)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output",
        default=None,
        help="Output workbook path (defaults by layout).",
    )
    parser.add_argument(
        "--punches",
        action="store_true",
        help="Write one row per punch (Phase 2 sample; same as --layout punches).",
    )
    parser.add_argument(
        "--layout",
        choices=sorted(LAYOUTS),
        default=None,
        help="Synthetic workbook layout to write (default: daily).",
    )
    args = parser.parse_args()

    layout_name = args.layout or ("punches" if args.punches else "daily")
    default_name, headers, rows = LAYOUTS[layout_name]
    output = (
        Path(args.output).expanduser()
        if args.output
        else Path(__file__).resolve().parent / default_name
    )
    build_workbook(
        output,
        rows,
        headers=headers,
        title_rows=layout_name == "title-rows",
    )
    print(f"Wrote {len(rows)} dummy attendance rows ({layout_name}) to {output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
