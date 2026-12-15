#!/usr/bin/env python3
"""Generates a blank Daily Attendance Excel template from the live roster.

Read-only export: fetches every student (all pages) via the backend
`listStudents` callable using a signed-in PRINCIPAL user (see
generate_student_master.py for credential handling), then writes one row
per student for the selected date with In-Time/Out-Time/Status left blank
for the operator to fill in before importing with daily_attendance_sync.py.

Usage:
    python generate_daily_attendance.py [--date YYYY-MM-DD] [--output-dir PATH]
"""

from __future__ import annotations

import argparse
import sys
from datetime import date, datetime
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from generate_student_master import (  # noqa: E402
    ExportError,
    call_backend,
    fetch_all_students,
    obtain_id_token,
)
from sync_attendance import BASE_DIR, load_dotenv  # noqa: E402

HEADERS = [
    "Roll Number",
    "Student Name",
    "Trade",
    "Batch",
    "Date",
    "In-Time",
    "Out-Time",
    "Status",
]


def _style_header_row(sheet, row: int = 1) -> None:
    for cell in sheet[row]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2563EB")


def build_daily_workbook(students: list[dict], attendance_date, output: Path) -> Path:
    """Writes DailyAttendance (one blank row per student) + README sheets."""
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "DailyAttendance"
    sheet.append(HEADERS)
    _style_header_row(sheet)
    for student in students:
        sheet.append(
            [
                student.get("rollNumber") or "",
                student.get("name") or "",
                student.get("tradeId") or "",
                student.get("batchId") or "",
                attendance_date,
                None,
                None,
                None,
            ]
        )
    for row in sheet.iter_rows(min_row=2, max_col=len(HEADERS)):
        row[0].number_format = "@"  # Roll Number as text
        row[4].number_format = "yyyy-mm-dd"
        row[5].number_format = "hh:mm:ss"
        row[6].number_format = "hh:mm:ss"
    for index, width in enumerate([16, 26, 14, 14, 13, 11, 11, 12], start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions

    readme = workbook.create_sheet("README")
    readme.column_dimensions["A"].width = 115
    lines = [
        "Daily Attendance Workbook — ITI Attendance Management System",
        "",
        "Purpose: record one day's attendance for every student, then import it with",
        "daily_attendance_sync.py (preview first, confirm, then sync to Firestore).",
        "Attendance is stored once per student per day and matched by Roll Number.",
        "",
        "Columns:",
        "- Roll Number (required, text): unique student identity. Do not change values.",
        "- Student Name (required): display name (informational; identity is the roll number).",
        "- Trade / Batch (required): must match the Student Master record for this roll.",
        "- Date (required): the attendance date (yyyy-mm-dd), same on every row.",
        "- In-Time / Out-Time: HH:MM[:SS] 24-hour (Excel time cells accepted too).",
        "- Status: PRESENT, ABSENT, LATE or HALF_DAY (see rules below).",
        "",
        "Rules:",
        "- One row per student per day. Blank rows are ignored; duplicate roll numbers are rejected.",
        "- Row with times and blank Status -> PRESENT. Single punch -> Out-Time stays blank.",
        "- ABSENT rows must have no In/Out times. ABSENT with times is invalid.",
        "- A row with neither times nor Status is invalid (not silently absent).",
        "- Blank Trade/Batch/Status cells: Status may be blank (derived); Trade/Batch must match master data.",
        "- Attendance punches are maintained separately from the Student Master workbook.",
        "",
        "Import:",
        "  python daily_attendance_sync.py --excel <this file> --dry-run   (preview, no writes)",
        "  python daily_attendance_sync.py --excel <this file>             (asks YES, then syncs)",
    ]
    for line in lines:
        readme.append([line])
    for row in readme.iter_rows(min_col=1, max_col=1):
        row[0].alignment = Alignment(wrap_text=True, vertical="top")

    output.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(output)
    return output


def main(argv: list[str] | None = None) -> int:
    load_dotenv(BASE_DIR / ".env")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", default=date.today().isoformat(), help="Attendance date YYYY-MM-DD (default: today).")
    parser.add_argument("--backend-url", default=None, help="Backend base URL (default: ITI_BACKEND_URL or local).")
    parser.add_argument(
        "--output-dir",
        default=str(BASE_DIR / "daily_attendance_exports"),
        help="Folder for the timestamped generated workbook.",
    )
    parser.add_argument("--page-size", type=int, default=500)
    args = parser.parse_args(argv)

    try:
        attendance_date = datetime.strptime(args.date, "%Y-%m-%d").date()
    except ValueError:
        print(f"Invalid --date {args.date!r} (expected YYYY-MM-DD).", file=sys.stderr)
        return 1

    backend_url = args.backend_url or __import__("os").environ.get("ITI_BACKEND_URL", "http://127.0.0.1:8081")
    try:
        token = obtain_id_token(backend_url)

        def call(name: str, data: dict) -> dict:
            return call_backend(backend_url, token, name, data)

        students = fetch_all_students(call, page_size=max(1, args.page_size))
    except ExportError as exc:
        print(f"Export failed: {exc}", file=sys.stderr)
        return 1

    timestamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    output = Path(args.output_dir).expanduser() / f"DailyAttendance_{attendance_date.isoformat()}_{timestamp}.xlsx"
    build_daily_workbook(students, attendance_date, output)
    print(f"Exported {len(students)} student row(s) for {attendance_date.isoformat()}.")
    print(f"Output: {output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
