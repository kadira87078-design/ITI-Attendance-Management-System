#!/usr/bin/env python3
"""Exports individual Student Excel workbooks from Firestore (read-only).

For every selected student this generates
``Student_<RollNumber>_<StudentName>.xlsx`` containing StudentProfile,
AttendanceHistory (sorted by date) and Summary sheets, plus an
``export_summary.xlsx`` index in the output folder. Firestore is the
source of truth; these files are export copies and this program never
writes to Firestore.

Authentication uses a signed-in user (PRINCIPAL for the full roster) via
the existing backend callables - see generate_student_master.py for the
credential environment variables (ITI_USER_TOKEN or
ITI_USER_EMAIL/ITI_USER_PASSWORD). Credentials are never printed.

Usage:
    python export_student_excels.py --all [--include-inactive] [--dry-run]
    python export_student_excels.py --roll ITI2024001
    python export_student_excels.py --uid demoStuA0001
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from datetime import date, datetime, time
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
from attendance_percentage import (  # noqa: E402
    aggregate_status_by_date,
    applicable_working_days,
    attendance_percent,
    date_bounds_from_records,
    normalize_holidays,
)
from sync_attendance import BASE_DIR, load_dotenv  # noqa: E402

PROFILE_FIELDS = [
    ("Student UID", "uid"),
    ("Roll Number", "rollNumber"),
    ("Student Name", "name"),
    ("Trade", "tradeId"),
    ("Batch", "batchId"),
    ("Phone", "phone"),
    ("Student Status", "status"),
]
HISTORY_HEADERS = [
    "Date",
    "Day",
    "Roll Number",
    "Student Name",
    "Trade",
    "Batch",
    "In-Time",
    "Out-Time",
    "Status",
    "Attendance Source",
]
SUMMARY_HEADERS = [
    "Roll Number",
    "Student Name",
    "Trade",
    "Batch",
    "Student Status",
    "Attendance Record Count",
    "Export Result",
    "File Name",
    "Error Reason",
]
KNOWN_STATUSES = ("PRESENT", "ABSENT", "LATE", "HALF_DAY")


def sanitize_filename_part(value: str, fallback: str = "Unknown") -> str:
    text = str(value or "").strip()
    text = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", text)
    text = re.sub(r"\s+", " ", text).strip(" .")
    text = re.sub(r"_+", "_", text)
    return text or fallback


def student_filename(student: dict) -> str:
    roll = sanitize_filename_part(student.get("rollNumber") or "", "NOROLL")
    name = sanitize_filename_part(student.get("name") or "")
    base = f"Student_{roll}_{name}"
    return base[:120].rstrip(" .") + ".xlsx"


def _style_header_row(sheet, row: int = 1) -> None:
    for cell in sheet[row]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2563EB")


def _parse_date_value(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str) and len(value) >= 10:
        try:
            return datetime.strptime(value[:10], "%Y-%m-%d").date()
        except ValueError:
            return None
    return None


def _parse_time_value(value):
    if isinstance(value, datetime):
        return value.time()
    if isinstance(value, time):
        return value
    if isinstance(value, str):
        text = value.strip()
        for fmt in ("%H:%M:%S", "%H:%M"):
            try:
                return datetime.strptime(text, fmt).time()
            except ValueError:
                continue
        if "T" in text:
            try:
                return datetime.fromisoformat(text.replace("Z", "+00:00")).time()
            except ValueError:
                return None
    return None


def summarize_records(
    records: list[dict],
    *,
    holidays=None,
    trade_id: str = "",
    date_from: date | None = None,
    date_to: date | None = None,
    today: date | None = None,
    working_days: int | None = None,
) -> list[tuple[str, object]]:
    """Summary metrics computed from the actual exported records.

    Attendance Percentage = Present Days / Applicable Working Days * 100,
    where Present Days = Present + 0.5 * Half Day and Applicable Working Days
    = scheduled working days in the selected range (Sundays and 1st/3rd
    Saturdays excluded) minus applicable holidays (GLOBAL plus the student's
    TRADE holidays). If no date range is explicit, the first/last record dates
    bound the range; a student with no records and no range has 0 working days
    and 0.0%. Days with no record are not counted as ABSENT, but elapsed
    working days stay in the denominator. Same-day duplicate records are
    aggregated once. Unknown statuses are listed individually, never merged.
    """
    raw_counts: dict[str, int] = {}
    for record in records or []:
        status = str(record.get("status") or "").strip().upper()
        raw_counts[status] = raw_counts.get(status, 0) + 1
    status_by_date = aggregate_status_by_date(records)
    counts: dict[str, int] = {}
    for status in status_by_date.values():
        counts[status] = counts.get(status, 0) + 1
    present = counts.get("PRESENT", 0)
    half = counts.get("HALF_DAY", 0)
    if working_days is None:
        min_date, max_date = date_bounds_from_records(records)
        start = date_from or min_date
        end = date_to or max_date
        cutoff = today or date.today()
        if start and not end:
            end = cutoff
        if end and not start:
            start = end
        working_days = applicable_working_days(
            start, end, holidays, trade_id, today=cutoff
        )
    percent = attendance_percent(present, half, working_days)
    dates = sorted(d for d in (k for k in status_by_date.keys()) if d is not None)
    rows: list[tuple[str, object]] = [
        ("Total Attendance Days", len(records or [])),
        ("Applicable Working Days", working_days),
        ("Present Days", present),
        ("Absent Days", counts.get("ABSENT", 0)),
        ("Late Days", counts.get("LATE", 0)),
        ("Half Days", half),
    ]
    for status in sorted(set(raw_counts) - set(KNOWN_STATUSES) - {""}):
        rows.append((f"{status.title()} Days", raw_counts[status]))
    if raw_counts.get(""):
        rows.append(("Status Unspecified Days", raw_counts[""]))
    rows.append(("Attendance Percentage", percent))
    rows.append(("First Attendance Date", dates[0] if dates else None))
    rows.append(("Last Attendance Date", dates[-1] if dates else None))
    return rows


def build_student_workbook(
    student: dict,
    records: list[dict],
    output: Path,
    *,
    holidays=None,
    today: date | None = None,
) -> Path:
    """Writes one student's workbook. Records are sorted by date ascending;
    historical snapshot fields on each record win over master values."""
    workbook = Workbook()

    profile = workbook.active
    profile.title = "StudentProfile"
    profile.append(["Field", "Value"])
    _style_header_row(profile)
    for label, field in PROFILE_FIELDS:
        value = student.get(field) or ""
        profile.append([label, value])
        if field in ("uid", "rollNumber"):
            profile.cell(row=profile.max_row, column=2).number_format = "@"
    profile.column_dimensions["A"].width = 20
    profile.column_dimensions["B"].width = 40
    for row in profile.iter_rows(min_row=2, max_col=1):
        row[0].font = Font(bold=True)

    history = workbook.create_sheet("AttendanceHistory")
    history.append(HISTORY_HEADERS)
    _style_header_row(history)

    def sort_key(record):
        parsed = _parse_date_value(record.get("date"))
        return (parsed.isoformat() if parsed else str(record.get("date") or ""), str(record.get("id") or ""))

    for record in sorted(records, key=sort_key):
        parsed_date = _parse_date_value(record.get("date"))
        day_name = parsed_date.strftime("%A") if parsed_date else ""
        row_number = history.max_row + 1
        history.append(
            [
                parsed_date,
                day_name,
                record.get("rollNumber") or student.get("rollNumber") or "",
                record.get("studentName") or student.get("name") or "",
                record.get("tradeId") or student.get("tradeId") or "",
                record.get("batchId") or student.get("batchId") or "",
                _parse_time_value(record.get("checkInTime")),
                _parse_time_value(record.get("checkOutTime")),
                str(record.get("status") or "").upper(),
                record.get("source") or "",
            ]
        )
        history.cell(row=row_number, column=1).number_format = "yyyy-mm-dd"
        history.cell(row=row_number, column=3).number_format = "@"
        history.cell(row=row_number, column=7).number_format = "hh:mm:ss"
        history.cell(row=row_number, column=8).number_format = "hh:mm:ss"
    for index, width in enumerate([13, 12, 15, 24, 12, 14, 11, 11, 13, 18], start=1):
        history.column_dimensions[get_column_letter(index)].width = width
    history.freeze_panes = "A2"
    history.auto_filter.ref = history.dimensions

    summary = workbook.create_sheet("Summary")
    summary.append(["Metric", "Count / Value"])
    _style_header_row(summary)
    for label, value in summarize_records(
        records,
        holidays=holidays,
        trade_id=student.get("tradeId") or "",
        today=today,
    ):
        summary.append([label, value])
        if isinstance(value, date):
            summary.cell(row=summary.max_row, column=2).number_format = "yyyy-mm-dd"
        if label == "Attendance Percentage":
            summary.cell(row=summary.max_row, column=2).number_format = '0.0"%"'
    summary.column_dimensions["A"].width = 30
    summary.column_dimensions["B"].width = 24
    for row in summary.iter_rows(min_row=2, max_col=1):
        row[0].font = Font(bold=True)

    output.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(output)
    return output


def write_export_summary(rows: list[dict], output: Path) -> Path:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "ExportSummary"
    sheet.append(SUMMARY_HEADERS)
    _style_header_row(sheet)
    for row in rows:
        sheet.append(
            [
                row.get("rollNumber", ""),
                row.get("name", ""),
                row.get("tradeId", ""),
                row.get("batchId", ""),
                row.get("status", ""),
                row.get("recordCount", 0),
                row.get("result", ""),
                row.get("fileName", ""),
                row.get("errorReason", ""),
            ]
        )
        sheet.cell(row=sheet.max_row, column=1).number_format = "@"
    for index, width in enumerate([16, 26, 12, 14, 15, 22, 15, 42, 50], start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    output.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(output)
    return output


def select_students(students, *, roll=None, uid=None, include_inactive=False):
    if uid:
        return [s for s in students if s.get("uid") == uid]
    if roll:
        target = roll.strip().upper()
        return [s for s in students if str(s.get("rollNumber") or "").upper() == target]
    if include_inactive:
        return list(students)
    return [s for s in students if str(s.get("status") or "ACTIVE").upper() == "ACTIVE"]


def enrich_phone(call, student: dict) -> None:
    uid = student.get("uid") or ""
    if not uid:
        return
    try:
        full = call("getStudent", {"studentUid": uid})
        if isinstance(full, dict) and full.get("phone"):
            student["phone"] = full["phone"]
    except ExportError:
        pass


def execute_export(
    *,
    call,
    output_dir: Path,
    roll=None,
    uid=None,
    include_inactive=False,
    dry_run=False,
    with_phone=True,
    holidays=None,
    today: date | None = None,
) -> dict:
    students = fetch_all_students(call)
    wanted = select_students(students, roll=roll, uid=uid, include_inactive=include_inactive)
    if (roll or uid) and not wanted:
        raise ExportError(f"No student found for {'UID' if uid else 'roll number'} {uid or roll}.")
    if holidays is None:
        holidays = normalize_holidays(call("listHolidays", {}))
    else:
        holidays = normalize_holidays(holidays)

    summary_rows: list[dict] = []
    exported_records = 0
    for student in wanted:
        base = {
            "rollNumber": student.get("rollNumber") or "",
            "name": student.get("name") or "",
            "tradeId": student.get("tradeId") or "",
            "batchId": student.get("batchId") or "",
            "status": student.get("status") or "",
        }
        try:
            if with_phone:
                enrich_phone(call, student)
            history = call("getStudentAttendanceHistory", {"studentUid": student["uid"]})
            records = history.get("records") or []
            mismatched = [r for r in records if r.get("studentUid") not in (None, student["uid"])]
            own_records = [r for r in records if r.get("studentUid") in (None, student["uid"])]
            note = f"Excluded {len(mismatched)} record(s) belonging to another student." if mismatched else ""
            if dry_run:
                summary_rows.append(
                    {**base, "recordCount": len(own_records), "result": "planned", "fileName": student_filename(student), "errorReason": note}
                )
                exported_records += len(own_records)
                continue
            file_name = student_filename(student)
            build_student_workbook(
                student,
                own_records,
                output_dir / file_name,
                holidays=holidays,
                today=today,
            )
            summary_rows.append(
                {**base, "recordCount": len(own_records), "result": "exported", "fileName": file_name, "errorReason": note}
            )
            exported_records += len(own_records)
        except Exception as exc:  # per-student isolation: never stop the whole export
            summary_rows.append(
                {**base, "recordCount": 0, "result": "failed", "fileName": "", "errorReason": str(exc)[:300]}
            )

    if not dry_run:
        write_export_summary(summary_rows, output_dir / "export_summary.xlsx")

    succeeded = sum(1 for r in summary_rows if r["result"] in ("exported", "planned"))
    return {
        "students": len(summary_rows),
        "succeeded": succeeded,
        "failed": len(summary_rows) - succeeded,
        "records": exported_records,
        "rows": summary_rows,
    }


def main(argv: list[str] | None = None) -> int:
    load_dotenv(BASE_DIR / ".env")
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--all", action="store_true", help="Export every student (active only unless --include-inactive).")
    group.add_argument("--roll", default=None, help="Export one student by roll number.")
    group.add_argument("--uid", default=None, help="Export one student by Student UID.")
    parser.add_argument("--include-inactive", action="store_true", help="With --all, also export INACTIVE/SUSPENDED students.")
    parser.add_argument("--dry-run", action="store_true", help="Plan only: fetch and report counts, create no files.")
    parser.add_argument("--no-phone-lookup", action="store_true", help="Skip per-student getStudent phone enrichment.")
    parser.add_argument("--backend-url", default=None)
    parser.add_argument("--output-dir", default=str(BASE_DIR / "individual_student_exports"))
    parser.add_argument("--page-size", type=int, default=500)
    args = parser.parse_args(argv)

    backend_url = args.backend_url or os.environ.get("ITI_BACKEND_URL", "http://127.0.0.1:8081")
    try:
        token = obtain_id_token(backend_url)

        def call(name: str, data: dict) -> dict:
            return call_backend(backend_url, token, name, data)

        # execute_export pages through fetch_all_students (500/page).
        result = execute_export(
            call=call,
            output_dir=Path(args.output_dir).expanduser(),
            roll=args.roll,
            uid=args.uid,
            include_inactive=args.include_inactive,
            dry_run=args.dry_run,
            with_phone=not args.no_phone_lookup,
        )
    except ExportError as exc:
        print(f"Export failed: {exc}", file=sys.stderr)
        return 1

    mode = "Dry-run plan" if args.dry_run else "Export complete"
    print(f"{mode}: {result['succeeded']} student(s) exported/planned, {result['failed']} failed, {result['records']} attendance record(s).")
    if not args.dry_run:
        print(f"Output folder: {Path(args.output_dir).expanduser()}")
        print(f"Summary workbook: {Path(args.output_dir).expanduser() / 'export_summary.xlsx'}")
    return 0 if result["failed"] == 0 else 3


if __name__ == "__main__":
    raise SystemExit(main())
