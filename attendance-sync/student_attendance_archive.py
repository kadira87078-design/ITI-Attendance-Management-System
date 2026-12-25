#!/usr/bin/env python3
"""Secondary local Excel archive of individual student attendance.

Firestore (written through the existing Node.js backend) remains the primary
and authoritative attendance database. This module only reads attendance back
through the existing backend callables and maintains one workbook per student
in ``attendance-sync/Student attendance/``:

    <SanitizedStudentName><StudentUniqueId>.xlsx

Each workbook has exactly three columns: Date, InTime, OutTime.

Any failure here is logged separately and never interrupts or rolls back a
successful Firestore synchronization.
"""

from __future__ import annotations

import logging
import os
import re
from datetime import date, datetime, time
from pathlib import Path
from typing import Any, Callable

from openpyxl import Workbook, load_workbook

import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from export_student_excels import (  # noqa: E402
    _parse_date_value,
    _parse_time_value,
    sanitize_filename_part,
)
from generate_student_master import (  # noqa: E402
    call_backend,
    fetch_all_students,
    obtain_id_token,
)
from sync_attendance import BASE_DIR, load_dotenv  # noqa: E402

ARCHIVE_DIR_NAME = "Student attendance"
ARCHIVE_HEADERS = ["Date", "InTime", "OutTime"]
DATE_FORMAT = "yyyy-mm-dd"
TIME_FORMAT = "hh:mm:ss"
# Accept 5-digit padded strings (e.g. "00001") or sequential numeric strings
# (e.g. "1", "123"). Reject "00000", "0", and empty/non-numeric strings.
UNIQUE_ID_RE = re.compile(r"^\d+$")
SUCCESS_STATUSES = frozenset({"synced", "updated", "duplicate"})


def is_valid_unique_id(value: Any) -> bool:
    return (
        isinstance(value, str)
        and bool(value)
        and UNIQUE_ID_RE.fullmatch(value)
        and value not in ("00000", "0")
    )


def archive_filename(student: dict) -> str:
    """Build '<StudentName><UniqueId>.xlsx' safely."""
    unique_id = str(student.get("studentUniqueId") or "")
    if not is_valid_unique_id(unique_id):
        raise ValueError("A valid studentUniqueId is required for the archive.")
    name = sanitize_filename_part(student.get("name") or "", "Student")
    # Preserve the numeric ID suffix exactly as stored (5-digit padded or sequential).
    name = name[:100].rstrip(" .") or "Student"
    return f"{name}{unique_id}.xlsx"


def parse_date(value: Any) -> date | None:
    return _parse_date_value(value)


def parse_time(record: dict, *keys: str) -> time | None:
    for key in keys:
        parsed = _parse_time_value(record.get(key))
        if parsed is not None:
            return parsed
    return None


def build_date_rows(records: list[dict]) -> dict[str, tuple[time | None, time | None]]:
    """Collapse records to one (InTime, OutTime) row per date, sorted later."""
    rows: dict[str, tuple[time | None, time | None]] = {}
    for record in records or []:
        if not isinstance(record, dict):
            continue
        parsed_date = parse_date(record.get("date"))
        if parsed_date is None:
            continue
        key = parsed_date.isoformat()
        in_time = parse_time(record, "checkInTime", "inTime")
        out_time = parse_time(record, "checkOutTime", "outTime")
        previous_in, previous_out = rows.get(key, (None, None))
        rows[key] = (in_time or previous_in, out_time or previous_out)
    return rows


def _time_value(value: time | None) -> time | None:
    return value


def _load_existing_rows(sheet) -> dict[str, tuple[time | None, time | None]]:
    rows: dict[str, tuple[time | None, time | None]] = {}
    for row in sheet.iter_rows(min_row=2, values_only=True):
        if not row or all(cell is None for cell in row):
            continue
        parsed_date = parse_date(row[0])
        if parsed_date is None:
            continue
        in_time = row[1] if isinstance(row[1], time) else parse_time({"inTime": row[1]}, "inTime")
        out_time = row[2] if isinstance(row[2], time) else parse_time({"outTime": row[2]}, "outTime")
        rows[parsed_date.isoformat()] = (in_time, out_time)
    return rows


def write_student_workbook(
    path: Path,
    rows_by_date: dict[str, tuple[time | None, time | None]],
) -> Path:
    """Create or update a 3-column workbook, preserving historical dates."""
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        workbook = load_workbook(path)
        sheet = workbook.active
        existing = _load_existing_rows(sheet)
    else:
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Attendance"
        existing = {}

    # New successfully synchronized values win for the same date.
    existing.update(rows_by_date)

    # Rewrite cleanly so the workbook has exactly the three required columns.
    workbook.remove(sheet)
    sheet = workbook.create_sheet("Attendance", 0)
    sheet.append(ARCHIVE_HEADERS)
    for date_key in sorted(existing.keys()):
        in_time, out_time = existing[date_key]
        sheet.append([parse_date(date_key), _time_value(in_time), _time_value(out_time)])
        row_num = sheet.max_row
        sheet.cell(row=row_num, column=1).number_format = DATE_FORMAT
        sheet.cell(row=row_num, column=2).number_format = TIME_FORMAT
        sheet.cell(row=row_num, column=3).number_format = TIME_FORMAT
    sheet.column_dimensions["A"].width = 14
    sheet.column_dimensions["B"].width = 12
    sheet.column_dimensions["C"].width = 12
    sheet.freeze_panes = "A2"

    # Atomic replace avoids half-written workbooks.
    temp_path = path.with_name(path.name + ".tmp")
    workbook.save(temp_path)
    os.replace(temp_path, path)
    return path


def _successful_sync_rows(
    successful_entries: list[dict],
    result_entries: list[dict] | None = None,
) -> dict[str, dict[str, tuple[time | None, time | None]]]:
    """Extract uid -> {date: (InTime, OutTime)} from successful sync results."""
    by_uid: dict[str, dict[str, tuple[time | None, time | None]]] = {}
    for entry in list(successful_entries or []) + list(result_entries or []):
        if not isinstance(entry, dict):
            continue
        if str(entry.get("status") or "") not in SUCCESS_STATUSES:
            continue
        uid = entry.get("studentUid")
        if not uid:
            continue
        date_key = parse_date(entry.get("date"))
        if date_key is None:
            continue
        in_time = parse_time(entry, "checkInTime", "inTime")
        out_time = parse_time(entry, "checkOutTime", "outTime")
        bucket = by_uid.setdefault(str(uid), {})
        prev_in, prev_out = bucket.get(date_key.isoformat(), (None, None))
        bucket[date_key.isoformat()] = (in_time or prev_in, out_time or prev_out)
    return by_uid


def update_student_archives(
    *,
    backend_url: str,
    successful_entries: list[dict],
    logger: logging.Logger,
    call: Callable[[str, dict], dict] | None = None,
    sync_client: Any | None = None,
    result_entries: list[dict] | None = None,
    archive_dir: Path | None = None,
    env: dict | None = None,
) -> int:
    """Update individual Excel archives after a successful Firestore sync.

    Never raises on archive errors: logs them separately and returns the number
    of workbooks updated. Firestore sync success/failure is independent.

    If ``sync_client`` is provided (a SyncClient instance), students are listed
    using sync device credentials (X-Sync-Device-Id / X-Sync-Key) instead of
    requiring Principal Firebase authentication credentials in the environment.
    """
    wanted_by_uid = _successful_sync_rows(successful_entries, result_entries)
    if not wanted_by_uid:
        return 0
    target_dir = Path(archive_dir) if archive_dir is not None else (BASE_DIR / ARCHIVE_DIR_NAME)
    try:
        if sync_client is not None:
            students_data = sync_client.listStudentsUsingSync()
            students = students_data.get("students") or []
            students_by_uid = {
                str(student.get("uid") or student.get("id") or ""): student
                for student in students
            }
        elif call is None:
            load_dotenv(Path(BASE_DIR) / ".env")
            token = obtain_id_token(backend_url, env=env)
            call = lambda name, data: call_backend(backend_url, token, name, data)  # noqa: E731
            students = fetch_all_students(call)
            students_by_uid = {
                str(student.get("uid") or student.get("id") or ""): student
                for student in students
            }
        else:
            students = fetch_all_students(call)
            students_by_uid = {
                str(student.get("uid") or student.get("id") or ""): student
                for student in students
            }
    except Exception as exc:
        logger.error("Student attendance archive skipped (backend read failed): %s", exc)
        return 0

    updated = 0
    for uid, date_rows in wanted_by_uid.items():
        try:
            student = students_by_uid.get(uid)
            if not student:
                logger.warning("Student attendance archive: no student profile for uid=%s", uid)
                continue
            if not is_valid_unique_id(student.get("studentUniqueId")):
                logger.warning(
                    "Student attendance archive: student uid=%s has no valid Student Unique ID",
                    uid,
                )
                continue
            # Fetch attendance history from the backend; if this fails per-student
            # (e.g. history not yet available) we skip that student so the overall
            # sync workflow is never broken by a single student's missing history.
            history: dict = {}
            if sync_client is not None:
                # Sync-device mode: fetch history through the sync-authenticated
                # backend endpoint (no Principal credentials needed).
                try:
                    history = sync_client.getStudentAttendanceHistoryUsingSync(uid)
                except Exception:
                    history = {}
                    logger.warning(
                        "Student attendance archive: sync history fetch failed for uid=%s; "
                        "falling back to newly synced dates merged into the existing workbook.",
                        uid,
                    )
            elif call:
                try:
                    history = call("getStudentAttendanceHistory", {"studentUid": uid})
                except Exception:
                    history = {}
                    logger.warning(
                        "Student attendance archive: history fetch failed for uid=%s; "
                        "skipping archive update for this student.",
                        uid,
                    )
            if not history.get("records") and sync_client is None:
                # No history available; skip this student so the sync is not
                # broken by a missing history entry. The sync’s successful dates
                # will be captured on the next run.
                logger.debug(
                    "Student attendance archive: no records in history for uid=%s; "
                    "skipping.",
                    uid,
                )
                continue
            # In sync-client mode with no history records, rows below start
            # empty and only the newly synced dates are merged in;
            # write_student_workbook preserves the workbook's existing
            # historical rows, so nothing is blanked or lost.
            records = [
                record
                for record in (history.get("records") or [])
                if isinstance(record, dict)
                and record.get("studentUid") in (None, uid)
            ]
            rows = build_date_rows(records)
            # Ensure successful dates from this sync are present even if history
            # cannot yet show them.
            for date_key, times in date_rows.items():
                prev_in, prev_out = rows.get(date_key, (None, None))
                rows[date_key] = (times[0] or prev_in, times[1] or prev_out)
            path = write_student_workbook(target_dir / archive_filename(student), rows)
            updated += 1
            logger.info("Student attendance archive updated: %s", path.name)
        except Exception as exc:
            logger.error("Student attendance archive failed for uid=%s: %s", uid, exc)
    return updated
