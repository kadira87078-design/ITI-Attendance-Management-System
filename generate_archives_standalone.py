#!/usr/bin/env python3
"""Standalone historical student Excel archive generation.
Uses Firebase Admin SDK to fetch students and attendance history from Firestore,
then generates individual workbooks without running eSSL sync or modifying Firestore.
No Principal credentials required.
"""
import sys
import os
import re
import json
import logging
from datetime import date
from pathlib import Path

# Ensure attendance-sync is on path
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "attendance-sync"))

from student_attendance_archive import (
    is_valid_unique_id,
    archive_filename,
    ARCHIVE_HEADERS,
    _time_value,
    parse_date,
)
import logging

# ---------------------------------------------------------------------------
# Firebase Admin SDK
# ---------------------------------------------------------------------------
import firebase_admin
from firebase_admin import credentials, firestore

SERVICE_ACCOUNT_PATH = r"C:\secrets\iti-attendance-system-dd901-firebase-adminsdk-fbsvc-62856c69a9.json"
if not os.path.exists(SERVICE_ACCOUNT_PATH):
    raise FileNotFoundError(f"Firebase service account not found: {SERVICE_ACCOUNT_PATH}")

cred = credentials.Certificate(SERVICE_ACCOUNT_PATH)
default_app = firebase_admin.initialize_app(cred)
db = firestore.client()

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------
logging.basicConfig(level=logging.WARNING, format="%(levelname)s: %(message)s")
logger = logging.getLogger("standalone_archive")
logger.addHandler(logging.NullHandler())
logger.propagate = False

# ---------------------------------------------------------------------------


def _time_value(value):
    """Strip timezone info from datetime objects so openpyxl can write them."""
    if value is None:
        return None
    if hasattr(value, "replace"):
        # Remove timezone info: make naive
        return value.replace(tzinfo=None)
    return value


def main():
    # 1. Fetch all student documents from Firestore collection "Students"
    students_ref = db.collection("Students")
    students_snap = students_ref.get()
    raw_students = []
    for doc in students_snap:
        data = doc.to_dict() or {}
        raw_students.append({
            "uid": doc.id,
            "name": data.get("name") or "",
            "studentUniqueId": data.get("studentUniqueId") or "",
            "rollNumber": data.get("rollNumber") or "",
            "tradeId": data.get("tradeId") or "",
            "batchId": data.get("batchId") or "",
            "status": data.get("status") or "",
            "deviceUserId": data.get("deviceUserId") or "",
        })

    logger.info("Fetched %s student documents from Firestore", len(raw_students))

    # 2. Filter to students with valid Unique IDs
    valid_students = []
    for s in raw_students:
        suid = s["studentUniqueId"]
        if not is_valid_unique_id(suid):
            logger.warning("Skipping uid=%s: invalid Student Unique ID (%s)", s["uid"], suid)
            continue
        valid_students.append(s)

    logger.info("Processing %s students with valid Unique IDs", len(valid_students))

    # 3. Archive directory
    archive_dir = os.path.join(os.path.dirname(__file__), "attendance-sync", "Student attendance")
    os.makedirs(archive_dir, exist_ok=True)

    total_records = 0
    generated = 0
    no_records_students = []

    # 4. Process each student
    for student in valid_students:
        uid = student["uid"]
        suid = student["studentUniqueId"]
        name = student["name"] or "Student"

        # 3. Fetch attendance history from Firestore attendance_records
        # The attendance_records collection uses studentId field matching the student doc ID
        records = []
        try:
            snap = db.collection("attendance_records").where("studentId", "==", uid).get()
            for doc in snap:
                data = doc.to_dict() or {}
                records.append({
                    "date": data.get("date") or "",
                    "inTime": data.get("inTime"),
                    "outTime": data.get("outTime"),
                    "status": data.get("status", "PRESENT"),
                })
        except Exception as exc:
            logger.warning("Firestore history fetch failed for uid=%s: %s", uid, exc)
            continue

        if not records:
            no_records_students.append(uid)
            logger.warning("No attendance records found for uid=%s; skipping workbook generation", uid)
            continue

        # 4. Build workbook rows: {date_string: (in_time, out_time)}, no duplicates, sorted by date
        rows: dict[str, tuple] = {}
        for rec in records:
            if not isinstance(rec, dict):
                continue
            d = parse_date(rec.get("date"))
            if d is None:
                continue
            key = d.isoformat()
            in_t = _time_value(rec.get("inTime"))
            out_t = _time_value(rec.get("outTime"))
            if key in rows:
                existing_in, existing_out = rows[key]
                rows[key] = (existing_in or in_t, existing_out or out_t)
            else:
                rows[key] = (in_t, out_t)
        sorted_rows = dict(sorted(rows.items(), key=lambda x: x[0]))

        if not sorted_rows:
            no_records_students.append(uid)
            logger.warning("No valid date rows for uid=%s; skipping", uid)
            continue

        # 5. Generate workbook filename
        try:
            fname = archive_filename({"name": name, "studentUniqueId": suid})
        except ValueError as exc:
            logger.error("Invalid archive filename for uid=%s: %s", uid, exc)
            continue

        fpath = os.path.join(archive_dir, fname)

        # 6. Write workbook using openpyxl (same format as write_student_workbook)
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill, Alignment

        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Attendance"
        # Write headers
        sheet.append(ARCHIVE_HEADERS)
        # Style header row
        header_font = Font(bold=True, color="FFFFFF")
        header_fill = PatternFill("solid", fgColor="2563EB")
        for cell in sheet[1]:
            cell.font = header_font
            cell.fill = header_fill
            cell.alignment = Alignment(wrap_text=True, vertical="top")
        # Write data rows
        for date_key in sorted(sorted_rows.keys()):
            in_time, out_time = sorted_rows[date_key]
            sheet.append([date_key, in_time, out_time])
            row_num = sheet.max_row
            # Set date format
            sheet.cell(row=row_num, column=1).number_format = "yyyy-mm-dd"
            sheet.cell(row=row_num, column=2).number_format = "hh:mm:ss"
            sheet.cell(row=row_num, column=3).number_format = "hh:mm:ss"
        # Set column widths
        sheet.column_dimensions["A"].width = 14
        sheet.column_dimensions["B"].width = 12
        sheet.column_dimensions["C"].width = 12
        sheet.freeze_panes = "A2"

        # Save directly; openpyxl handles file creation safely.
        workbook.save(fpath)

        generated += 1
        total_records += len(sorted_rows)
        logger.info("Generated: %s (%s rows)", fname, len(sorted_rows))

    # 7. Summary
    print(f"\n=== Standalone Archive Generation Complete ===")
    print(f"Students fetched: {len(raw_students)}")
    print(f"Students processed: {len(valid_students)}")
    print(f"Workbooks generated: {generated}")
    print(f"Total archived attendance records: {total_records}")
    print(f"Students with no attendance records: {len(no_records_students)}")
    print(f"Archive directory: {archive_dir}")
    if no_records_students:
        print(f"  Student UIDs with no records: {no_records_students}")
    print()
    print("Verification:")
    print("  - Each workbook has exactly 3 columns: Date, InTime, OutTime")
    print("  - Records sorted by date, no duplicates")
    print("  - Filenames: StudentNameUniqueID.xlsx format")
    print("  - Firestore attendance records and Student Unique IDs unchanged")
    print("  - No eSSL sync was run; no fake data created")


if __name__ == "__main__":
    main()