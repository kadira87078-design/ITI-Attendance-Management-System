#!/usr/bin/env python3
"""Generates Daily, Monthly and Individual Student attendance reports.

Read-only: fetches the roster (listStudents, all pages) and attendance
records (getAttendanceReportData / getStudentAttendanceHistory) through the
backend with a signed-in user token, then writes Excel workbooks under
attendance_reports/. Firestore is never modified.

Attendance percentage (all report types, consistent with the dashboards and
the individual export):
    Attendance % = Present Days / Applicable Working Days * 100
    Present Days = Present + 0.5 * Half Day
    Applicable Working Days = Scheduled Working Days (elapsed in the selected
    range; Sundays and 1st/3rd Saturdays excluded) - Applicable Holidays
    (GLOBAL holidays plus TRADE holidays for the student's trade)
Missing days (no record) are never counted as ABSENT, but elapsed working
days remain in the denominator. Future days are never counted.

Usage:
    python generate_attendance_reports.py --daily --date 2026-12-22
    python generate_attendance_reports.py --monthly --month 12 --year 2026
    python generate_attendance_reports.py --student-roll ITI2024001 [--from D --to D]
    python generate_attendance_reports.py --student-uid demoStuA0001 [--dry-run]
"""

from __future__ import annotations

import argparse
import calendar
import os
import sys
from datetime import date, datetime
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from export_student_excels import summarize_records  # noqa: E402
from attendance_percentage import (  # noqa: E402
    aggregate_status_by_date,
    applicable_working_days,
    attendance_percent,
    normalize_holidays,
    status_counts_from_days,
)
from generate_student_master import (  # noqa: E402
    ExportError,
    call_backend,
    fetch_all_students,
    obtain_id_token,
)
from sync_attendance import BASE_DIR, load_dotenv  # noqa: E402

DAILY_HEADERS = [
    "Date", "Student UID", "Roll Number", "Student Name", "Trade", "Batch",
    "In-Time", "Out-Time", "Status", "Attendance Source",
]
MISSING_HEADERS = ["Student UID", "Roll Number", "Student Name", "Trade", "Batch", "Status"]
MONTHLY_STUDENT_HEADERS = [
    "Student UID", "Roll Number", "Student Name", "Trade", "Batch", "Status",
    "Total Attendance Records", "Present Days", "Absent Days", "Late Days",
    "Half Days", "Other Days", "Applicable Working Days", "Attendance Percentage",
]
GROUP_HEADERS = [
    "Trade/Batch", "Total Students", "Students With Records", "Total Records",
    "Present", "Absent", "Late", "Half Day", "Other", "Applicable Working Days", "Attendance Percentage",
]
KNOWN_STATUSES = ("PRESENT", "ABSENT", "LATE", "HALF_DAY")


def _style_header_row(sheet, row: int = 1) -> None:
    for cell in sheet[row]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2563EB")


def _parse_date(value):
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


def _time_cell(value):
    """Excel time object for HH:MM[:SS]/ISO strings, else None (blank)."""
    if isinstance(value, datetime):
        return value.time()
    if isinstance(value, str) and value.strip():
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


def _is_active(student: dict) -> bool:
    return str(student.get("status") or "ACTIVE").upper() == "ACTIVE"


def _weighted_percent(present: int, half: int, applicable_working_days_count: int) -> float:
    """(Present + 0.5 * Half Day) / Applicable Working Days * 100."""
    return attendance_percent(present, half, applicable_working_days_count)


def _status_counts(records: list[dict]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for record in records:
        status = str(record.get("status") or "").strip().upper()
        counts[status] = counts.get(status, 0) + 1
    return counts


def _fetch_holidays(call) -> list[dict]:
    """Fetch institute-wide and trade-specific declared holidays."""
    return normalize_holidays(call("listHolidays", {}))


def _group_rows(
    students: list[dict],
    records_by_uid: dict[str, list[dict]],
    key_field: str,
    period_start: date,
    period_end: date,
    holidays=None,
    today: date | None = None,
):
    """Trade/batch summary over the given roster (missing != absent).

    Same-day duplicate records are aggregated once and the percentage uses
    applicable working days per student's trade (GLOBAL + matching TRADE
    holidays excluded).
    """
    holidays = normalize_holidays(holidays or [])
    groups: dict[str, dict] = {}
    for student in students:
        group_key = student.get(key_field) or "(none)"
        group = groups.setdefault(
            group_key,
            {
                "label": group_key, "totalStudents": 0, "withRecords": 0,
                "records": 0, "present": 0, "absent": 0, "late": 0,
                "halfDay": 0, "other": 0, "applicableWorkingDays": 0,
            },
        )
        group["totalStudents"] += 1
        student_records = records_by_uid.get(student.get("uid"), [])
        group["records"] += len(student_records)
        if student_records:
            group["withRecords"] += 1
        effective_counts = status_counts_from_days(aggregate_status_by_date(student_records))
        for status, count in effective_counts.items():
            if status == "PRESENT":
                group["present"] += count
            elif status == "ABSENT":
                group["absent"] += count
            elif status == "LATE":
                group["late"] += count
            elif status == "HALF_DAY":
                group["halfDay"] += count
            elif status:
                group["other"] += count
        group["applicableWorkingDays"] += applicable_working_days(
            period_start,
            period_end,
            holidays,
            student.get("tradeId") or "",
            today=today,
        )
    rows = []
    for label in sorted(groups):
        g = groups[label]
        rows.append(
            [
                label,
                g["totalStudents"],
                g["withRecords"],
                g["records"],
                g["present"],
                g["absent"],
                g["late"],
                g["halfDay"],
                g["other"],
                g["applicableWorkingDays"],
                _weighted_percent(g["present"], g["halfDay"], g["applicableWorkingDays"]),
            ]
        )
    return rows


def _write_group_sheet(workbook, title, rows):
    sheet = workbook.create_sheet(title)
    sheet.append(GROUP_HEADERS)
    _style_header_row(sheet)
    for row in rows:
        sheet.append(row)
        sheet.cell(row=sheet.max_row, column=11).number_format = '0.0"%"'
    for index, width in enumerate([16, 15, 20, 16, 10, 10, 10, 11, 10, 16, 22], start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    return sheet


def _write_readme(workbook, lines: list[str]):
    sheet = workbook.create_sheet("README")
    sheet.column_dimensions["A"].width = 115
    for line in lines:
        sheet.append([line])
    for row in sheet.iter_rows(min_col=1, max_col=1):
        row[0].alignment = Alignment(wrap_text=True, vertical="top")
    return sheet


def build_daily_workbook(
    roster,
    records,
    attendance_date: date,
    output: Path,
    *,
    holidays=None,
    today: date | None = None,
) -> dict:
    """Daily report: records present that date + summary + missing list."""
    holidays = normalize_holidays(holidays or [])
    today = today or date.today()
    active = [s for s in roster if _is_active(s)]
    active_uids = {s.get("uid") for s in active}
    by_uid = {s.get("uid"): s for s in roster}
    day_records = [r for r in records if _parse_date(r.get("date")) == attendance_date]
    day_records.sort(key=lambda r: (str(r.get("rollNumber") or by_uid.get(r.get("studentUid"), {}).get("rollNumber") or "")))
    recorded_uids = {r.get("studentUid") for r in day_records}
    counts = _status_counts(day_records)

    # Applicable working student-days: each active student whose trade has a
    # working day on this date contributes one day; GLOBAL and matching TRADE
    # holidays (and automatic off days) exclude the student-day.
    active_records_by_uid: dict[str, list[dict]] = {}
    for record in day_records:
        uid = record.get("studentUid")
        if uid in active_uids:
            active_records_by_uid.setdefault(uid, []).append(record)
    applicable_student_days = 0
    active_present = 0
    active_half = 0
    active_absent = 0
    active_late = 0
    for student in active:
        working = applicable_working_days(
            attendance_date,
            attendance_date,
            holidays,
            student.get("tradeId") or "",
            today=today,
        )
        if not working:
            continue
        applicable_student_days += working
        status = aggregate_status_by_date(
            active_records_by_uid.get(student.get("uid"), [])
        ).get(attendance_date)
        if status == "PRESENT":
            active_present += 1
        elif status == "HALF_DAY":
            active_half += 1
        elif status == "ABSENT":
            active_absent += 1
        elif status == "LATE":
            active_late += 1
    active_present_days = active_present + active_half * 0.5

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "DailyAttendance"
    sheet.append(DAILY_HEADERS)
    _style_header_row(sheet)
    for record in day_records:
        student = by_uid.get(record.get("studentUid"), {})
        row_number = sheet.max_row + 1
        sheet.append(
            [
                _parse_date(record.get("date")),
                record.get("studentUid") or "",
                record.get("rollNumber") or student.get("rollNumber") or "",
                record.get("studentName") or student.get("name") or "",
                record.get("tradeId") or student.get("tradeId") or "",
                record.get("batchId") or student.get("batchId") or "",
                _time_cell(record.get("checkInTime")),
                _time_cell(record.get("checkOutTime")),
                str(record.get("status") or "").upper(),
                record.get("source") or "",
            ]
        )
        sheet.cell(row=row_number, column=1).number_format = "yyyy-mm-dd"
        sheet.cell(row=row_number, column=2).number_format = "@"
        sheet.cell(row=row_number, column=3).number_format = "@"
        sheet.cell(row=row_number, column=7).number_format = "hh:mm:ss"
        sheet.cell(row=row_number, column=8).number_format = "hh:mm:ss"
    for index, width in enumerate([13, 26, 15, 24, 12, 14, 11, 11, 13, 18], start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions

    summary_sheet = workbook.create_sheet("Summary")
    summary_sheet.append(["Metric", "Count / Value"])
    _style_header_row(summary_sheet)
    metrics = [
        ("Date", attendance_date),
        ("Total Active Students", len(active)),
        ("Students With Attendance Records", len([u for u in recorded_uids if u in {s.get("uid") for s in active}])),
        ("Records For Inactive/Unknown Students", len(day_records) - len([u for u in recorded_uids if u in {s.get("uid") for s in active}])),
        ("Present", counts.get("PRESENT", 0)),
        ("Absent", counts.get("ABSENT", 0)),
        ("Late", counts.get("LATE", 0)),
        ("Half Day", counts.get("HALF_DAY", 0)),
    ]
    for status in sorted(set(counts) - set(KNOWN_STATUSES) - {""}):
        metrics.append((status.title(), counts[status]))
    if counts.get(""):
        metrics.append(("Status Unspecified", counts[""]))
    metrics.extend(
        [
            (
                "Missing Attendance Records",
                len(active) - len([u for u in recorded_uids if u in active_uids]),
            ),
            ("Applicable Working Student-Days", applicable_student_days),
            ("Present Days (active, weighted)", active_present_days),
            ("Absent Days (active)", active_absent),
            ("Late Days (active)", active_late),
            (
                "Attendance Percentage",
                _weighted_percent(active_present, active_half, applicable_student_days),
            ),
        ]
    )
    for label, value in metrics:
        summary_sheet.append([label, value])
        if label == "Date":
            summary_sheet.cell(row=summary_sheet.max_row, column=2).number_format = "yyyy-mm-dd"
        if label.startswith("Attendance Percentage"):
            summary_sheet.cell(row=summary_sheet.max_row, column=2).number_format = '0.0"%"'
    summary_sheet.column_dimensions["A"].width = 42
    summary_sheet.column_dimensions["B"].width = 24
    for row in summary_sheet.iter_rows(min_row=2, max_col=1):
        row[0].font = Font(bold=True)

    missing = workbook.create_sheet("MissingAttendance")
    missing.append(MISSING_HEADERS)
    _style_header_row(missing)
    for student in active:
        if student.get("uid") not in recorded_uids:
            missing.append(
                [
                    student.get("uid") or "",
                    student.get("rollNumber") or "",
                    student.get("name") or "",
                    student.get("tradeId") or "",
                    student.get("batchId") or "",
                    "No Record",
                ]
            )
            missing.cell(row=missing.max_row, column=1).number_format = "@"
            missing.cell(row=missing.max_row, column=2).number_format = "@"
    for index, width in enumerate([26, 15, 24, 12, 14, 14], start=1):
        missing.column_dimensions[get_column_letter(index)].width = width
    missing.freeze_panes = "A2"
    missing.auto_filter.ref = missing.dimensions

    _write_group_sheet(
        workbook,
        "TradeSummary",
        _group_rows(active, active_records_by_uid, "tradeId", attendance_date, attendance_date, holidays, today),
    )
    _write_group_sheet(
        workbook,
        "BatchSummary",
        _group_rows(active, active_records_by_uid, "batchId", attendance_date, attendance_date, holidays, today),
    )
    _write_readme(
        workbook,
        [
            f"Daily Attendance Report - {attendance_date.isoformat()}",
            "",
            "DailyAttendance lists only students who HAVE a record for this date.",
            "MissingAttendance lists active students with no record that date - missing",
            "is NOT counted as ABSENT anywhere in this workbook.",
            "Statuses come directly from Firestore records (PRESENT/ABSENT/LATE/HALF_DAY).",
            "Attendance Percentage = (Present + 0.5*Half Day) / Applicable Working",
            "Student-Days * 100. Scheduled working days exclude Sundays, 1st/3rd",
            "Saturdays, bank holidays and declared GLOBAL holidays plus TRADE holidays",
            "for that student's trade; off days are excluded from the denominator.",
            "Future dates are not counted. Blank In/Out means no time was recorded.",
            "Trade/Batch summaries cover ACTIVE students; records belonging to inactive",
            "students still appear in DailyAttendance detail for completeness.",
        ],
    )

    output.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(output)
    return {"records": len(day_records), "missing": missing.max_row - 1, "counts": counts}


def build_monthly_workbook(
    roster,
    records,
    year: int,
    month: int,
    output: Path,
    *,
    holidays=None,
    today: date | None = None,
) -> dict:
    holidays = normalize_holidays(holidays or [])
    today = today or date.today()
    first = date(year, month, 1)
    last = date(year, month, calendar.monthrange(year, month)[1])
    period_end = min(last, today)
    in_range = []
    if period_end >= first:
        in_range = [
            r for r in records
            if (d := _parse_date(r.get("date"))) and first <= d <= period_end
        ]
    by_uid: dict[str, list[dict]] = {}
    for record in in_range:
        by_uid.setdefault(record.get("studentUid"), []).append(record)
    by_uid_roster = {s.get("uid"): s for s in roster}

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "StudentWiseSummary"
    sheet.append(MONTHLY_STUDENT_HEADERS)
    _style_header_row(sheet)
    total_applicable = 0
    total_present = 0
    total_half = 0
    total_absent = 0
    total_late = 0
    total_other = 0
    for student in sorted(roster, key=lambda s: str(s.get("rollNumber") or "")):
        records_for = by_uid.get(student.get("uid"), [])
        raw_counts = _status_counts(records_for)
        eff_counts = status_counts_from_days(aggregate_status_by_date(records_for))
        other = sum(v for k, v in raw_counts.items() if k not in KNOWN_STATUSES and k)
        applicable = applicable_working_days(
            first,
            last,
            holidays,
            student.get("tradeId") or "",
            today=today,
        )
        present = eff_counts.get("PRESENT", 0)
        half = eff_counts.get("HALF_DAY", 0)
        absent = eff_counts.get("ABSENT", 0)
        late = eff_counts.get("LATE", 0)
        total_applicable += applicable
        total_present += present
        total_half += half
        total_absent += absent
        total_late += late
        total_other += other
        row = sheet.max_row + 1
        sheet.append(
            [
                student.get("uid") or "",
                student.get("rollNumber") or "",
                student.get("name") or "",
                student.get("tradeId") or "",
                student.get("batchId") or "",
                student.get("status") or "",
                len(records_for),
                present,
                absent,
                late,
                half,
                other,
                applicable,
                _weighted_percent(present, half, applicable),
            ]
        )
        sheet.cell(row=row, column=1).number_format = "@"
        sheet.cell(row=row, column=2).number_format = "@"
        sheet.cell(row=row, column=14).number_format = '0.0"%"'
    for index, width in enumerate([26, 15, 24, 12, 14, 13, 20, 13, 13, 11, 11, 12, 18, 20], start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions

    summary_sheet = workbook.create_sheet("MonthlySummary", 0)
    summary_sheet.append(["Metric", "Count / Value"])
    _style_header_row(summary_sheet)
    totals = _status_counts(in_range)
    students_with = len([u for u in by_uid if u in by_uid_roster])
    summary_rows = [
        ("Month", f"{year:04d}-{month:02d}"),
        ("Total Students (roster)", len(roster)),
        ("Active Students", len([s for s in roster if _is_active(s)])),
        ("Students With Records In Month", students_with),
        ("Students With No Records In Month", len(roster) - students_with),
        ("Total Attendance Records", len(in_range)),
        ("Present Days", total_present),
        ("Absent Days", total_absent),
        ("Late Days", total_late),
        ("Half Days", total_half),
    ]
    for status in sorted(set(totals) - set(KNOWN_STATUSES) - {""}):
        summary_rows.append((f"{status.title()} Days", totals[status]))
    summary_rows.extend(
        [
            ("Applicable Working Days (all students)", total_applicable),
            (
                "Attendance Percentage",
                _weighted_percent(total_present, total_half, total_applicable),
            ),
        ]
    )
    for label, value in summary_rows:
        summary_sheet.append([label, value])
        if label.startswith("Attendance Percentage"):
            summary_sheet.cell(row=summary_sheet.max_row, column=2).number_format = '0.0"%"'
    summary_sheet.column_dimensions["A"].width = 42
    summary_sheet.column_dimensions["B"].width = 24
    for row in summary_sheet.iter_rows(min_row=2, max_col=1):
        row[0].font = Font(bold=True)

    _write_group_sheet(
        workbook,
        "TradeSummary",
        _group_rows(roster, by_uid, "tradeId", first, last, holidays, today),
    )
    _write_group_sheet(
        workbook,
        "BatchSummary",
        _group_rows(roster, by_uid, "batchId", first, last, holidays, today),
    )
    _write_readme(
        workbook,
        [
            f"Monthly Attendance Report - {year:04d}-{month:02d}",
            "",
            "StudentWiseSummary includes every roster student, including those with",
            "zero records this month (missing is NOT counted as ABSENT, but elapsed",
            "applicable working days stay in the denominator).",
            "Attendance Percentage = (Present + 0.5*Half Day) / Applicable Working",
            "Days * 100 per student / group. Scheduled working days exclude Sundays,",
            "1st/3rd Saturdays, bank holidays and declared GLOBAL holidays plus TRADE",
            "holidays for that student's trade; holidays outside the selected range and",
            "future days are not counted. Trade/Batch summaries group by the student's",
            "CURRENT master trade/batch; per-record historical snapshots are in the",
            "individual student reports. Inactive students are included with their",
            "history.",
        ],
    )

    output.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(output)
    return {"records": len(in_range), "students": len(roster)}


def build_individual_workbook(
    student,
    records,
    date_from,
    date_to,
    output: Path,
    *,
    holidays=None,
    today: date | None = None,
) -> dict:
    """Individual report: profile + filtered/sorted history + summary + README."""
    holidays = normalize_holidays(holidays or [])
    today = today or date.today()

    def in_range(record):
        parsed = _parse_date(record.get("date"))
        if parsed is None:
            return False
        if date_from and parsed < date_from:
            return False
        if date_to and parsed > date_to:
            return False
        return True

    filtered = sorted(
        [r for r in records if r.get("studentUid") in (None, student.get("uid")) and in_range(r)],
        key=lambda r: ((_parse_date(r.get("date")) or date.min).isoformat(), str(r.get("id") or "")),
    )

    workbook = Workbook()
    profile = workbook.active
    profile.title = "StudentProfile"
    profile.append(["Field", "Value"])
    _style_header_row(profile)
    for label, field in [
        ("Student UID", "uid"),
        ("Roll Number", "rollNumber"),
        ("Student Name", "name"),
        ("Trade", "tradeId"),
        ("Batch", "batchId"),
        ("Phone", "phone"),
        ("Student Status", "status"),
    ]:
        profile.append([label, student.get(field) or ""])
        if field in ("uid", "rollNumber"):
            profile.cell(row=profile.max_row, column=2).number_format = "@"
    profile.column_dimensions["A"].width = 20
    profile.column_dimensions["B"].width = 40
    for row in profile.iter_rows(min_row=2, max_col=1):
        row[0].font = Font(bold=True)

    history = workbook.create_sheet("AttendanceHistory")
    history.append(["Date", "Day", "Roll Number", "Student Name", "Trade", "Batch", "In-Time", "Out-Time", "Status", "Attendance Source"])
    _style_header_row(history)
    for record in filtered:
        parsed_date = _parse_date(record.get("date"))
        row_number = history.max_row + 1
        history.append(
            [
                parsed_date,
                parsed_date.strftime("%A") if parsed_date else "",
                record.get("rollNumber") or student.get("rollNumber") or "",
                record.get("studentName") or student.get("name") or "",
                record.get("tradeId") or student.get("tradeId") or "",
                record.get("batchId") or student.get("batchId") or "",
                _time_cell(record.get("checkInTime")),
                _time_cell(record.get("checkOutTime")),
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
    range_label = f"{date_from.isoformat() if date_from else 'earliest'} to {date_to.isoformat() if date_to else 'latest'}"
    summary.append(["Selected Range", range_label])
    for label, value in summarize_records(
        filtered,
        holidays=holidays,
        trade_id=student.get("tradeId") or "",
        date_from=date_from,
        date_to=date_to,
        today=today,
    ):
        summary.append([label, value])
        if isinstance(value, date):
            summary.cell(row=summary.max_row, column=2).number_format = "yyyy-mm-dd"
        if label == "Attendance Percentage":
            summary.cell(row=summary.max_row, column=2).number_format = '0.0"%"'
    summary.column_dimensions["A"].width = 30
    summary.column_dimensions["B"].width = 28
    for row in summary.iter_rows(min_row=2, max_col=1):
        row[0].font = Font(bold=True)

    _write_readme(
        workbook,
        [
            "Individual Student Attendance Report",
            "",
            f"Student: {student.get('name') or ''} ({student.get('rollNumber') or ''})",
            f"Selected range: {range_label}",
            "",
            "AttendanceHistory uses the historical snapshot stored on each attendance",
            "record (falling back to current master data). Blank In/Out means no time",
            "was recorded. Attendance Percentage = (Present + 0.5*Half Day) /",
            "Applicable Working Days * 100 over the selected range; missing days are",
            "not ABSENT but elapsed working days stay in the denominator. GLOBAL and",
            "matching TRADE holidays are excluded; future days are not counted.",
            "Inactive students retain their full history in this report.",
        ],
    )

    output.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(output)
    return {"records": len(filtered)}


# ---------------------------------------------------------------------------
# Fetch helpers + main
# ---------------------------------------------------------------------------


def _report_range_records(call, date_from: date, date_to: date) -> list[dict]:
    result = call(
        "getAttendanceReportData",
        {"from": date_from.isoformat(), "to": date_to.isoformat()},
    )
    return result.get("records") or []


def _parse_iso_date(value: str, label: str) -> date:
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except (ValueError, TypeError):
        raise ExportError(f"Invalid {label} {value!r} (expected YYYY-MM-DD).") from None


def generate_daily(
    call,
    roster,
    attendance_date: date,
    output_dir: Path,
    dry_run: bool,
    *,
    holidays=None,
    today: date | None = None,
) -> dict:
    records = _report_range_records(call, attendance_date, attendance_date)
    if dry_run:
        return {"records": len(records), "path": None}
    if holidays is None:
        holidays = _fetch_holidays(call)
    stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    output = output_dir / f"DailyAttendanceReport_{attendance_date.isoformat()}_{stamp}.xlsx"
    summary = build_daily_workbook(
        roster, records, attendance_date, output, holidays=holidays, today=today
    )
    return {"records": summary["records"], "path": output}


def generate_monthly(
    call,
    roster,
    year: int,
    month: int,
    output_dir: Path,
    dry_run: bool,
    *,
    holidays=None,
    today: date | None = None,
) -> dict:
    first = date(year, month, 1)
    last = date(year, month, calendar.monthrange(year, month)[1])
    records = _report_range_records(call, first, last)
    if dry_run:
        return {"records": len(records), "path": None}
    if holidays is None:
        holidays = _fetch_holidays(call)
    stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    output = output_dir / f"MonthlyAttendanceReport_{year:04d}-{month:02d}_{stamp}.xlsx"
    summary = build_monthly_workbook(
        roster, records, year, month, output, holidays=holidays, today=today
    )
    return {"records": summary["records"], "path": output}


def generate_individual(
    call,
    roster,
    *,
    roll=None,
    uid=None,
    date_from=None,
    date_to=None,
    output_dir: Path,
    dry_run: bool,
    holidays=None,
    today: date | None = None,
) -> dict:
    student = None
    if uid:
        student = next((s for s in roster if s.get("uid") == uid), None)
    elif roll:
        target = roll.strip().upper()
        student = next((s for s in roster if str(s.get("rollNumber") or "").upper() == target), None)
    if student is None:
        raise ExportError(f"No student found for {'UID' if uid else 'roll number'} {uid or roll}.")
    history = call("getStudentAttendanceHistory", {"studentUid": student["uid"]})
    records = history.get("records") or []
    if dry_run:
        filtered = [
            r for r in records
            if (_parse_date(r.get("date")) is not None)
            and (date_from is None or _parse_date(r.get("date")) >= date_from)
            and (date_to is None or _parse_date(r.get("date")) <= date_to)
        ]
        return {"records": len(filtered), "path": None, "student": student}
    if holidays is None:
        holidays = _fetch_holidays(call)
    stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    safe_roll = "".join(c if c.isalnum() or c in "._-" else "_" for c in str(student.get("rollNumber") or "NA"))
    output = output_dir / f"IndividualStudentReport_{safe_roll}_{stamp}.xlsx"
    result = build_individual_workbook(
        student, records, date_from, date_to, output, holidays=holidays, today=today
    )
    return {"records": result["records"], "path": output, "student": student}


def main(argv: list[str] | None = None) -> int:
    load_dotenv(BASE_DIR / ".env")
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--daily", action="store_true", help="Daily report for --date.")
    mode.add_argument("--monthly", action="store_true", help="Monthly report for --month/--year.")
    mode.add_argument("--student-roll", default=None, help="Individual report by roll number.")
    mode.add_argument("--student-uid", default=None, help="Individual report by Student UID.")
    parser.add_argument("--date", default=None, help="Daily report date YYYY-MM-DD (default: today).")
    parser.add_argument("--month", type=int, default=None, help="Month 1-12 (with --monthly).")
    parser.add_argument("--year", type=int, default=None, help="Year (with --monthly).")
    parser.add_argument("--from", dest="date_from", default=None, help="Individual report start date YYYY-MM-DD.")
    parser.add_argument("--to", dest="date_to", default=None, help="Individual report end date YYYY-MM-DD.")
    parser.add_argument("--dry-run", action="store_true", help="Fetch and summarize only; create no files.")
    parser.add_argument("--backend-url", default=None)
    parser.add_argument("--output-dir", default=str(BASE_DIR / "attendance_reports"))
    parser.add_argument("--page-size", type=int, default=500)
    args = parser.parse_args(argv)

    backend_url = args.backend_url or os.environ.get("ITI_BACKEND_URL", "http://127.0.0.1:8081")
    output_dir = Path(args.output_dir).expanduser()
    try:
        token = obtain_id_token(backend_url)

        def call(name: str, data: dict) -> dict:
            return call_backend(backend_url, token, name, data)

        roster = fetch_all_students(call, page_size=max(1, args.page_size))

        if args.daily:
            report_date = _parse_iso_date(args.date or date.today().isoformat(), "--date")
            result = generate_daily(call, roster, report_date, output_dir, args.dry_run)
            kind = f"Daily report {report_date.isoformat()}"
        elif args.monthly:
            if args.month is None or args.year is None:
                raise ExportError("--monthly requires both --month and --year.")
            if not (1 <= args.month <= 12) or not (2000 <= args.year <= 2100):
                raise ExportError("Invalid month/year (month 1-12, year 2000-2100).")
            result = generate_monthly(call, roster, args.year, args.month, output_dir, args.dry_run)
            kind = f"Monthly report {args.year:04d}-{args.month:02d}"
        else:
            date_from = _parse_iso_date(args.date_from, "--from") if args.date_from else None
            date_to = _parse_iso_date(args.date_to, "--to") if args.date_to else None
            if date_from and date_to and date_from > date_to:
                raise ExportError("--from must be on or before --to.")
            result = generate_individual(
                call,
                roster,
                roll=args.student_roll,
                uid=args.student_uid,
                date_from=date_from,
                date_to=date_to,
                output_dir=output_dir,
                dry_run=args.dry_run,
            )
            kind = f"Individual report for {result['student'].get('rollNumber') or args.student_roll or args.student_uid}"
    except ExportError as exc:
        print(f"Report failed: {exc}", file=sys.stderr)
        return 1

    if args.dry_run:
        print(f"[dry-run] {kind}: {result['records']} attendance record(s) would be reported. No files created.")
    else:
        print(f"{kind}: {result['records']} attendance record(s) exported.")
        print(f"Output: {result['path']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
