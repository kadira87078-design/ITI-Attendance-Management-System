#!/usr/bin/env python3
"""
ITI Attendance - eSSL Excel Sync (Phase 1)
==========================================

Runs on the local college PC next to the eSSL biometric machine:

    eSSL machine -> Excel export -> THIS PROGRAM -> secure backend -> Firestore

It reads an Excel workbook, validates each attendance row, skips rows that were
already processed, and posts new rows to the production backend endpoint
`POST /call/syncAttendance`. The backend performs the student mapping, duplicate
prevention and Firestore write. This program never holds Firebase Admin
credentials; it authenticates with a dedicated per-PC sync key.

Safety:
  * --dry-run validates and prints without sending or changing state.
  * The sync key is read from ITI_SYNC_KEY (or --key) and is never logged.
  * Invalid/unknown rows are reported and skipped; they do not stop the batch.
  * A backend/network failure does not mark rows as processed, so the next run
    retries them.

See README.md for setup and the sample workbook workflow.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import re
import secrets
import sys
import time
from dataclasses import dataclass, field
from datetime import date as date_cls
from datetime import datetime, time as time_cls
from datetime import timedelta
from http import client as httpclient
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any, Iterable
from urllib import error as urlerror
from urllib import request as urlrequest

try:
    import openpyxl
except ImportError:  # pragma: no cover - guidance path
    print(
        "Missing dependency: openpyxl. Install it with:\n"
        "    python -m pip install -r attendance-sync/requirements.txt",
        file=sys.stderr,
    )
    raise

BASE_DIR = Path(__file__).resolve().parent
PROGRAM = "iti-essl-sync"
DEFAULT_EXCEL = BASE_DIR / "sample_attendance.xlsx"
DEFAULT_STATE_FILE = BASE_DIR / "sync_state.json"
DEFAULT_LOG_FILE = BASE_DIR / "logs" / "sync.log"

MAX_BATCH = 500
VALID_STATUSES = {"PRESENT", "ABSENT", "LATE", "HALF_DAY"}
MACHINE_USER_ID_RE = re.compile(r"^[A-Za-z0-9._@/:#-]{1,128}$")
SUBJECT_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")

# Column headers are matched case-insensitively after punctuation is collapsed.
# Phase 3 makes these aliases configurable (--layout-file); the defaults below
# cover the Phase 1/2 samples plus common eSSL-style header spellings. They are
# synthetic compatibility aliases, not a verified real-machine export format.
COLUMN_ALIASES = {
    "machine user id": {
        "machine user id",
        "machine userid",
        "machine id",
        "machine no",
        "machine number",
        "machine user",
        "user id",
        "userid",
        "user no",
        "employee code",
        "emp code",
        "employee id",
        "emp id",
        "card no",
        "card number",
        "student id",
        "enrollment no",
        "enrolment no",
        "roll no",
        "roll number",
    },
    "student name": {"student name", "name", "student", "employee name", "emp name"},
    "attendance date": {
        "attendance date",
        "date",
        "punch date",
        "attendance dt",
        "att date",
        "log date",
        "attendance day",
        "date of attendance",
    },
    "in time": {
        "in time",
        "intime",
        "check in",
        "check in time",
        "punch in",
        "first in",
        "in",
    },
    "out time": {
        "out time",
        "outtime",
        "check out",
        "check out time",
        "punch out",
        "last out",
        "out",
    },
    # Single-timestamp layouts (one row per punch).
    "punch time": {
        "punch time",
        "punchtime",
        "time",
        "punch",
        "log time",
        "machine time",
        "attendance time",
    },
    # A single cell containing both the date and the time.
    "punch datetime": {
        "punch datetime",
        "punch date time",
        "date time",
        "datetime",
        "timestamp",
        "punch timestamp",
        "attendance datetime",
        "log datetime",
        "punch dt",
    },
    # Optional explicit punch direction (IN/OUT), if an export provides it.
    "direction": {
        "direction",
        "punch direction",
        "punch type",
        "in out",
        "in/out",
        "entry exit",
        "entry/exit",
        "io",
        "i/o",
    },
    "status": {"status", "attendance status"},
    "subject id": {"subject id", "subject", "subject code"},
}
REQUIRED_COLUMNS = ("machine user id",)
TIME_SOURCE_COLUMNS = ("in time", "out time", "punch time", "punch datetime")
DATE_SOURCE_COLUMNS = ("attendance date", "punch datetime")
KNOWN_COLUMNS = tuple(COLUMN_ALIASES)

# Direction tokens accepted when an export has an explicit direction column.
# Numeric codes are deliberately not guessed: 1/0 mean different things on
# different devices.
DIRECTION_IN_TOKENS = {
    "in",
    "i",
    "in time",
    "punch in",
    "check in",
    "checkin",
    "entry",
    "entry in",
}
DIRECTION_OUT_TOKENS = {
    "out",
    "o",
    "out time",
    "punch out",
    "check out",
    "checkout",
    "exit",
    "entry out",
}
EXCEL_EPOCH = datetime(1899, 12, 30)
MAX_HEADER_SCAN_ROWS = 200
DEFAULT_HEADER_SCAN_ROWS = 20
MAX_MAPPING_IDS = 1000

# Statuses that are recorded in state as "done" and not retried automatically.
# `error` (a transient server-side write failure) is intentionally absent.
DONE_STATUSES = {
    "synced",
    "updated",
    "duplicate",
    "manual_conflict",
    "invalid",
    "unknown_student",
    "ambiguous_student",
    "inactive_student",
}
SKIPPED_STATUSES = {
    "invalid",
    "unknown_student",
    "ambiguous_student",
    "inactive_student",
}


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


class ConfigError(Exception):
    """Bad command line / environment configuration."""


class WorkbookError(Exception):
    """The workbook is missing, unreadable or has an unusable layout."""


class BackendError(Exception):
    """The backend rejected or could not be reached."""

    def __init__(self, message: str, *, fatal: bool, status: int | None = None):
        super().__init__(message)
        self.fatal = fatal
        self.status = status


# ---------------------------------------------------------------------------
# Excel reading and row validation
# ---------------------------------------------------------------------------


def normalize_header(value: Any) -> str:
    text = "" if value is None else str(value).strip().lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def cell_to_str(value: Any) -> str:
    """Converts an Excel cell to a trimmed string without losing integers."""
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(value, (date_cls, time_cls)):
        return value.isoformat()
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


# ---------------------------------------------------------------------------
# Configurable column layout (Phase 3)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ColumnLayout:
    """Header alias mapping and header-discovery settings.

    Defaults are synthetic compatibility aliases, not a confirmed real eSSL
    export layout. A JSON file (--layout-file) can add aliases for an export.
    """

    aliases: dict[str, frozenset[str]]
    required: tuple[str, ...] = REQUIRED_COLUMNS
    header_scan_rows: int = DEFAULT_HEADER_SCAN_ROWS

    @classmethod
    def default(cls) -> "ColumnLayout":
        return cls(
            aliases={
                name: frozenset(normalize_header(alias) for alias in values)
                for name, values in COLUMN_ALIASES.items()
            },
            required=REQUIRED_COLUMNS,
            header_scan_rows=DEFAULT_HEADER_SCAN_ROWS,
        )

    def resolve(self, header_value: Any) -> str | None:
        normalized = normalize_header(header_value)
        if not normalized:
            return None
        for name, aliases in self.aliases.items():
            if normalized in aliases:
                return name
        return None

    @classmethod
    def from_file(cls, path: Path) -> "ColumnLayout":
        if not path.exists():
            raise ConfigError(f"Layout file not found: {path}")
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ConfigError(f"Layout file {path} is unreadable: {exc}") from exc
        return cls.from_mapping(payload, source=str(path))

    @classmethod
    def from_mapping(
        cls, payload: Any, source: str = "layout"
    ) -> "ColumnLayout":
        if not isinstance(payload, dict):
            raise ConfigError(f"{source} must contain a JSON object.")

        base: dict[str, set[str]] = {
            name: {normalize_header(value) for value in values}
            for name, values in COLUMN_ALIASES.items()
        }
        if payload.get("replaceAliases") is True:
            base = {name: set() for name in COLUMN_ALIASES}

        alias_config = payload.get("aliases", payload.get("columns"))
        if alias_config is not None:
            if not isinstance(alias_config, dict):
                raise ConfigError(f"{source}: 'aliases' must be an object.")
            for raw_name, raw_aliases in alias_config.items():
                canonical = normalize_header(raw_name)
                if canonical not in COLUMN_ALIASES:
                    raise ConfigError(
                        f"{source}: unknown column {raw_name!r}; expected one of "
                        f"{', '.join(KNOWN_COLUMNS)}."
                    )
                if isinstance(raw_aliases, str):
                    values = [raw_aliases]
                elif isinstance(raw_aliases, list) and all(
                    isinstance(value, str) for value in raw_aliases
                ):
                    values = raw_aliases
                else:
                    raise ConfigError(
                        f"{source}: aliases for {raw_name!r} must be a string or list of strings."
                    )
                for alias in values:
                    normalized = normalize_header(alias)
                    if not normalized:
                        raise ConfigError(
                            f"{source}: blank alias for {raw_name!r} is not allowed."
                        )
                    base[canonical].add(normalized)

        required_config = payload.get("required", list(REQUIRED_COLUMNS))
        if not isinstance(required_config, list) or not all(
            isinstance(value, str) for value in required_config
        ):
            raise ConfigError(f"{source}: 'required' must be a list of column names.")
        required = tuple(normalize_header(value) for value in required_config)
        for name in required:
            if name not in COLUMN_ALIASES:
                raise ConfigError(
                    f"{source}: unknown required column {name!r}; expected one of "
                    f"{', '.join(KNOWN_COLUMNS)}."
                )
        if "machine user id" not in required:
            required = ("machine user id",) + required

        scan_rows = payload.get(
            "headerScanRows",
            payload.get("header_scan_rows", DEFAULT_HEADER_SCAN_ROWS),
        )
        if (
            not isinstance(scan_rows, int)
            or isinstance(scan_rows, bool)
            or not 1 <= scan_rows <= MAX_HEADER_SCAN_ROWS
        ):
            raise ConfigError(
                f"{source}: 'headerScanRows' must be an integer from 1 to "
                f"{MAX_HEADER_SCAN_ROWS}."
            )

        owner: dict[str, str] = {}
        for name, aliases in base.items():
            for alias in aliases:
                previous = owner.get(alias)
                if previous is not None and previous != name:
                    raise ConfigError(
                        f"{source}: header alias {alias!r} is configured for both "
                        f"{previous!r} and {name!r}."
                    )
                owner[alias] = name

        return cls(
            aliases={name: frozenset(values) for name, values in base.items()},
            required=required,
            header_scan_rows=scan_rows,
        )


def resolve_layout(
    args: argparse.Namespace, logger: logging.Logger | None = None
) -> ColumnLayout:
    """Builds the column layout from --layout-file, if one was supplied."""
    layout_file = getattr(args, "layout_file", None)
    if not layout_file:
        return ColumnLayout.default()
    try:
        layout = ColumnLayout.from_file(Path(layout_file).expanduser())
    except ConfigError as exc:
        if logger:
            logger.error("%s", exc)
        raise
    if logger:
        logger.info("Using column layout %s", layout_file)
    return layout


# ---------------------------------------------------------------------------
# Date / time parsing
# ---------------------------------------------------------------------------


def _excel_serial_to_datetime(value: float) -> datetime:
    if not 1 <= value <= 2_958_465:
        raise ValueError(f"number {value!r} is not a valid Excel date/time")
    return EXCEL_EPOCH + timedelta(days=value)


def _format_excel_fraction(value: float) -> str:
    if not 0 <= value < 1:
        raise ValueError(f"time {value!r} is not a fraction of a day")
    total = round(value * 24 * 3600) % (24 * 3600)
    return f"{total // 3600:02d}:{(total % 3600) // 60:02d}:{total % 60:02d}"


def parse_date(value: Any) -> str:
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date_cls):
        return value.isoformat()
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return _excel_serial_to_datetime(float(value)).date().isoformat()
    text = cell_to_str(value)
    if not text:
        raise ValueError("date is empty")
    text = re.sub(r"\s+", " ", text)
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).date().isoformat()
    except ValueError:
        pass
    for fmt in (
        "%Y-%m-%d",
        "%d-%m-%Y",
        "%d/%m/%Y",
        "%Y/%m/%d",
        "%d.%m.%Y",
        "%Y.%m.%d",
        "%Y%m%d",
        "%d-%b-%Y",
        "%d %b %Y",
        "%b %d %Y",
        "%b %d, %Y",
    ):
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            continue
    raise ValueError(
        f"unrecognized date {text!r} (supported: YYYY-MM-DD, DD-MM-YYYY, "
        "DD/MM/YYYY, YYYY/MM/DD, DD.MM.YYYY, YYYYMMDD, DD Mon YYYY)"
    )


def parse_time(value: Any) -> str | None:
    """Returns canonical HH:MM:SS, or None for an empty cell."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.strftime("%H:%M:%S")
    if isinstance(value, time_cls):
        return value.strftime("%H:%M:%S")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        # Excel stores times as a fraction of a day.
        return _format_excel_fraction(float(value))
    text = cell_to_str(value).strip()
    if not text:
        return None
    text = re.sub(r"\s+", " ", text)
    if re.match(r"^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}[ T]\d", text):
        try:
            return datetime.fromisoformat(
                text.replace("Z", "+00:00")
            ).strftime("%H:%M:%S")
        except ValueError:
            pass
    for fmt in (
        "%H:%M:%S",
        "%H:%M",
        "%H:%M:%S.%f",
        "%I:%M:%S %p",
        "%I:%M %p",
        "%I:%M:%S%p",
        "%I:%M%p",
    ):
        try:
            return datetime.strptime(text, fmt).strftime("%H:%M:%S")
        except ValueError:
            continue
    # eSSL sometimes exports 09.05 or 09.05.30.
    dotted = text.replace(".", ":")
    for fmt in ("%H:%M:%S", "%H:%M"):
        try:
            return datetime.strptime(dotted, fmt).strftime("%H:%M:%S")
        except ValueError:
            continue
    raise ValueError(
        f"unrecognized time {text!r} (supported: HH:MM, HH:MM:SS, HH.MM, "
        "12-hour AM/PM, or an Excel time value)"
    )


def parse_datetime(value: Any) -> tuple[str, str]:
    """Parses a single date+time cell into (YYYY-MM-DD, HH:MM:SS)."""
    if isinstance(value, datetime):
        return value.date().isoformat(), value.strftime("%H:%M:%S")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        parsed = _excel_serial_to_datetime(float(value))
        return parsed.date().isoformat(), parsed.strftime("%H:%M:%S")
    text = cell_to_str(value)
    if not text:
        raise ValueError("punch date/time is empty")
    text = re.sub(r"\s+", " ", text)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return parsed.date().isoformat(), parsed.strftime("%H:%M:%S")
    except ValueError:
        pass
    normalized = text.replace("T", " ")
    for fmt in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%d-%m-%Y %H:%M:%S",
        "%d-%m-%Y %H:%M",
        "%d/%m/%Y %H:%M:%S",
        "%d/%m/%Y %H:%M",
        "%Y/%m/%d %H:%M:%S",
        "%Y/%m/%d %H:%M",
        "%d.%m.%Y %H:%M:%S",
        "%d.%m.%Y %H:%M",
        "%d-%b-%Y %H:%M:%S",
    ):
        try:
            parsed = datetime.strptime(normalized, fmt)
            return parsed.date().isoformat(), parsed.strftime("%H:%M:%S")
        except ValueError:
            continue
    raise ValueError(
        f"unrecognized date/time {text!r} (use YYYY-MM-DD HH:MM[:SS])"
    )


def parse_direction(value: Any) -> str | None:
    """Returns IN/OUT or None; rejects unknown direction tokens."""
    normalized = normalize_header(value)
    if not normalized:
        return None
    if normalized in DIRECTION_IN_TOKENS:
        return "IN"
    if normalized in DIRECTION_OUT_TOKENS:
        return "OUT"
    raise ValueError(
        f"unrecognized punch direction {cell_to_str(value)!r} (use IN or OUT)"
    )


def time_to_minutes(value: str) -> int:
    hh, mm, *_ = value.split(":")
    return int(hh) * 60 + int(mm)


# ---------------------------------------------------------------------------
# Workbook reading
# ---------------------------------------------------------------------------


def _resolve_header(
    header_values: Iterable[Any], layout: ColumnLayout
) -> tuple[dict[int, str], dict[str, int], list[str]]:
    column_map: dict[int, str] = {}
    seen: dict[str, int] = {}
    duplicates: list[str] = []
    for index, raw_header in enumerate(header_values):
        canonical = layout.resolve(raw_header)
        if canonical is None:
            continue
        if canonical in seen:
            duplicates.append(canonical)
            continue
        seen[canonical] = index
        column_map[index] = canonical
    return column_map, seen, duplicates


def _missing_header_requirements(
    seen: dict[str, int], layout: ColumnLayout
) -> list[str]:
    present = set(seen)
    missing = [name for name in layout.required if name not in present]
    if not present.intersection(DATE_SOURCE_COLUMNS):
        missing.append("attendance date (or punch datetime)")
    if not present.intersection(TIME_SOURCE_COLUMNS) and "status" not in present:
        missing.append("a time column (or status)")
    return missing


def _is_repeated_header(
    values: Iterable[Any], column_map: dict[int, str], layout: ColumnLayout
) -> bool:
    values_list = list(values)
    matches = 0
    for index, canonical in column_map.items():
        if index < len(values_list) and layout.resolve(values_list[index]) == canonical:
            matches += 1
            if matches >= 2:
                return True
    return False


def load_rows(
    path: Path,
    layout: ColumnLayout | None = None,
    logger: logging.Logger | None = None,
) -> list[dict[str, Any]]:
    """Reads the active worksheet into row dicts keyed by canonical headers.

    The header row is discovered within the first `layout.header_scan_rows`
    rows, so title/metadata rows before the header are tolerated. Blank rows and
    repeated header rows are skipped. Raises WorkbookError with an actionable
    message when no usable header is found.
    """
    layout = layout or ColumnLayout.default()
    if not path.exists():
        raise WorkbookError(f"Excel file not found: {path}")
    try:
        workbook = openpyxl.load_workbook(path, read_only=True, data_only=True)
    except Exception as exc:  # openpyxl raises several unrelated types
        raise WorkbookError(f"Could not open {path.name}: {exc}") from exc

    try:
        sheet = workbook.active
        rows_iter = sheet.iter_rows(values_only=True)

        header_row_number: int | None = None
        column_map: dict[int, str] | None = None
        seen_headers: dict[str, int] = {}
        last_duplicate: list[str] = []

        for row_number, values in enumerate(rows_iter, start=1):
            if row_number > layout.header_scan_rows:
                break
            if values is None:
                continue
            candidate_map, candidate_seen, duplicates = _resolve_header(
                values, layout
            )
            if not candidate_map:
                continue
            missing = _missing_header_requirements(candidate_seen, layout)
            if duplicates:
                last_duplicate = duplicates
                if missing:
                    continue
                raise WorkbookError(
                    f"Duplicate column(s) for {', '.join(sorted(set(duplicates)))} "
                    f"in the header row of {path.name}."
                )
            if missing:
                continue
            header_row_number = row_number
            column_map = candidate_map
            seen_headers = candidate_seen
            break

        if header_row_number is None or column_map is None:
            if last_duplicate:
                raise WorkbookError(
                    f"Duplicate column(s) for {', '.join(sorted(set(last_duplicate)))} "
                    f"in the header row of {path.name}."
                )
            raise WorkbookError(
                f"Could not find an attendance header row in the first "
                f"{layout.header_scan_rows} row(s) of {path.name}. Expected "
                "'Machine User ID' plus 'Attendance Date' (or 'Punch Date Time') "
                "and a time or status column. Add aliases with --layout-file; "
                "see README.md for supported column names."
            )

        rows: list[dict[str, Any]] = []
        repeated_headers = 0
        for row_number, values in enumerate(
            rows_iter, start=header_row_number + 1
        ):
            if values is None:
                continue
            if all(cell_to_str(value) == "" for value in values):
                continue
            if _is_repeated_header(values, column_map, layout):
                repeated_headers += 1
                if logger:
                    logger.info(
                        "Row %s repeats the header row; skipping.", row_number
                    )
                continue
            row: dict[str, Any] = {"_row_number": row_number}
            for index, name in column_map.items():
                row[name] = values[index] if index < len(values) else None
            rows.append(row)
        if logger and repeated_headers:
            logger.info(
                "Skipped %s repeated header row(s) in %s.",
                repeated_headers,
                path.name,
            )
        return rows
    finally:
        workbook.close()


def record_fingerprint(record: dict[str, Any]) -> str:
    payload = "\x1f".join(
        [
            record["machineUserId"],
            record["date"],
            record.get("inTime") or "",
            record.get("outTime") or "",
            record["status"],
            record.get("subjectId") or "",
        ]
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:32]


def build_record(row: dict[str, Any]) -> tuple[dict[str, Any] | None, list[str], list[str]]:
    """Validates one worksheet row.

    Returns (record, errors, warnings). `record` is None when errors exist.
    """
    errors: list[str] = []
    warnings: list[str] = []
    row_number = row.get("_row_number", "?")

    machine_user_id = cell_to_str(row.get("machine user id"))
    if not machine_user_id:
        errors.append("Machine User ID is required.")
    elif not MACHINE_USER_ID_RE.match(machine_user_id):
        errors.append(
            "Machine User ID has unsupported characters or is longer than 128."
        )

    try:
        attendance_date = parse_date(row.get("attendance date"))
    except ValueError as exc:
        attendance_date = ""
        errors.append(str(exc))

    try:
        in_time = parse_time(row.get("in time"))
    except ValueError as exc:
        in_time = None
        errors.append(f"In Time: {exc}")

    try:
        out_time = parse_time(row.get("out time"))
    except ValueError as exc:
        out_time = None
        errors.append(f"Out Time: {exc}")

    status = cell_to_str(row.get("status")).upper()
    if status and status not in VALID_STATUSES:
        errors.append(f"Status {status!r} is not one of {sorted(VALID_STATUSES)}.")
    if not status:
        if in_time:
            status = "PRESENT"
        else:
            errors.append(
                "Status is required when In Time is empty (use ABSENT for no-shows)."
            )
    if status == "ABSENT" and (in_time or out_time):
        errors.append("An ABSENT row must not have In Time or Out Time.")
    elif status and status != "ABSENT" and not in_time:
        errors.append(f"In Time is required for status {status}.")

    if in_time and out_time and time_to_minutes(out_time) < time_to_minutes(in_time):
        errors.append("Out Time cannot be earlier than In Time.")

    subject_id = cell_to_str(row.get("subject id")) or None
    if subject_id and not SUBJECT_ID_RE.match(subject_id):
        errors.append(
            "Subject ID may only contain letters, numbers, dot, underscore or hyphen."
        )

    student_name = cell_to_str(row.get("student name"))
    if not student_name:
        warnings.append(
            "Student Name is blank; it is informational only and not used to match students."
        )
    if not machine_user_id:
        warnings.append(
            f"Row {row_number}: Student Name is not used as an identifier."
        )

    if errors:
        return None, errors, warnings

    record = {
        "rowId": "",  # filled below
        "machineUserId": machine_user_id,
        "studentName": student_name,
        "date": attendance_date,
        "inTime": in_time,
        "outTime": out_time,
        "status": status,
        "subjectId": subject_id,
    }
    record["rowId"] = record_fingerprint(record)
    return record, [], warnings


# ---------------------------------------------------------------------------
# Multi-punch parsing and aggregation (Phase 2)
# ---------------------------------------------------------------------------


def build_punch_row(
    row: dict[str, Any],
) -> tuple[dict[str, Any] | None, list[str], list[str]]:
    """Parses one worksheet row into raw punches.

    Supported row shapes (chosen by the headers that exist in the workbook):
      * In Time and/or Out Time columns;
      * a single Punch Time column (one row per punch);
      * a Punch Date Time column containing date and time together;
      * an optional Direction column (IN/OUT) alongside a single timestamp.

    Neither In nor Out is required as long as another timestamp exists, so
    exports that emit one row per punch work without inventing times. `ABSENT`
    rows carry no punches. Original clock values are preserved (canonicalized
    to HH:MM:SS, including seconds when the source has them).

    Returns (parsed, errors, warnings). `parsed` is None when errors exist.
    """
    errors: list[str] = []
    warnings: list[str] = []

    machine_user_id = cell_to_str(row.get("machine user id")).strip()
    if not machine_user_id:
        errors.append("Machine User ID is required.")
    elif not MACHINE_USER_ID_RE.match(machine_user_id):
        errors.append(
            "Machine User ID has unsupported characters or is longer than 128."
        )

    attendance_date = ""
    punch_datetime_time: str | None = None
    has_punch_datetime = bool(cell_to_str(row.get("punch datetime")).strip())
    has_attendance_date = bool(cell_to_str(row.get("attendance date")).strip())

    if has_punch_datetime:
        try:
            attendance_date, punch_datetime_time = parse_datetime(
                row.get("punch datetime")
            )
        except ValueError as exc:
            errors.append(f"Punch Date Time: {exc}")
        if has_attendance_date:
            try:
                explicit_date = parse_date(row.get("attendance date"))
            except ValueError as exc:
                errors.append(f"Attendance Date: {exc}")
            else:
                if attendance_date and explicit_date != attendance_date:
                    errors.append(
                        f"Punch Date Time date {attendance_date!r} does not match "
                        f"Attendance Date {explicit_date!r}."
                    )
    else:
        try:
            attendance_date = parse_date(row.get("attendance date"))
        except ValueError as exc:
            errors.append(str(exc))

    try:
        in_time = parse_time(row.get("in time"))
    except ValueError as exc:
        in_time = None
        errors.append(f"In Time: {exc}")

    try:
        out_time = parse_time(row.get("out time"))
    except ValueError as exc:
        out_time = None
        errors.append(f"Out Time: {exc}")

    try:
        punch_time = parse_time(row.get("punch time"))
    except ValueError as exc:
        punch_time = None
        errors.append(f"Punch Time: {exc}")

    try:
        direction = parse_direction(row.get("direction"))
    except ValueError as exc:
        direction = None
        errors.append(f"Direction: {exc}")

    status = cell_to_str(row.get("status")).upper()
    if status and status not in VALID_STATUSES:
        errors.append(f"Status {status!r} is not one of {sorted(VALID_STATUSES)}.")

    punch_values = [
        value
        for value in (in_time, out_time, punch_time, punch_datetime_time)
        if value
    ]
    punches = sorted(set(punch_values))
    directions: dict[str, str] = {}

    if direction:
        single_timestamp = punch_time or punch_datetime_time
        if single_timestamp:
            directions[single_timestamp] = direction
        elif in_time or out_time:
            warnings.append(
                "Direction column ignored: In/Out columns already define direction."
            )
        else:
            warnings.append("Direction column ignored: the row has no timestamp.")

    if status == "ABSENT":
        if punch_values:
            errors.append(
                "An ABSENT row must not have In Time, Out Time, Punch Time or "
                "Punch Date Time."
            )
    else:
        if not punch_values:
            errors.append(
                "A row must have an In Time, Out Time, Punch Time or Punch Date "
                "Time (or Status ABSENT)."
            )
        if (
            in_time
            and out_time
            and time_to_minutes(out_time) < time_to_minutes(in_time)
        ):
            errors.append("Out Time cannot be earlier than In Time in the same row.")

    subject_id = cell_to_str(row.get("subject id")) or None
    if subject_id and not SUBJECT_ID_RE.match(subject_id):
        errors.append(
            "Subject ID may only contain letters, numbers, dot, underscore or hyphen."
        )

    student_name = cell_to_str(row.get("student name"))
    if not student_name:
        warnings.append(
            "Student Name is blank; it is informational only and not used to match students."
        )

    if errors:
        return None, errors, warnings

    return (
        {
            "machineUserId": machine_user_id,
            "studentName": student_name,
            "date": attendance_date,
            "subjectId": subject_id,
            "punches": punches,
            "directions": directions,
            "explicitStatus": status or None,
            "rowNumber": row.get("_row_number", "?"),
        },
        [],
        warnings,
    )


def aggregate_group_key(machine_user_id: str, attendance_date: str, subject_id: str | None = None) -> str:
    # Daily model: one group per student per day, regardless of any subject
    # column (the subject_id argument is accepted for compatibility and
    # ignored).
    return f"{machine_user_id}|{attendance_date}|"


def aggregate_fingerprint(record: dict[str, Any]) -> str:
    fields = [
        record["machineUserId"],
        record["date"],
        record.get("subjectId") or "",
        record["status"],
        ",".join(record.get("punches") or []),
    ]
    directions = record.get("punchDirections") or {}
    if directions:
        # Only include this when direction was actually supplied, so state
        # written by the Phase 1/2 parser keeps the same fingerprints.
        fields.append(",".join(f"{key}={value}" for key, value in sorted(directions.items())))
    return hashlib.sha256("\x1f".join(fields).encode("utf-8")).hexdigest()[:32]


def build_aggregate_record(
    group: dict[str, Any], logger: logging.Logger | None = None
) -> dict[str, Any]:
    """Collapses all punches for one student/date/subject into one record.

    Earliest punch = In Time, latest punch = Out Time. A single punch produces
    a record with no Out Time (it is never copied into Out Time). Repeated
    timestamps are de-duplicated; conflicting explicit statuses are resolved
    deterministically and logged.

    Phase 3: if the workbook has an explicit Direction column, the directions
    are preserved (never invented) and a direction sequence is validated. The
    earliest/latest times remain the stored check-in/check-out because that is
    the existing attendance schema; for a normal sequence (starts IN, ends OUT)
    the two agree. Anomalous sequences are logged and left as earliest/latest.
    """
    punches = sorted(group["punches"])
    statuses = group["statuses"]

    if punches:
        if "ABSENT" in statuses and logger:
            logger.warning(
                "ABSENT row(s) ignored for %s on %s because punches exist.",
                group["machineUserId"],
                group["date"],
            )
        explicit = [value for value in statuses if value != "ABSENT"]
        if explicit:
            status = explicit[0]
            if len(set(explicit)) > 1 and logger:
                logger.warning(
                    "Conflicting statuses %s for %s on %s; using %s.",
                    sorted(set(explicit)),
                    group["machineUserId"],
                    group["date"],
                    status,
                )
        else:
            status = "PRESENT"
        in_time = punches[0]
        out_time = punches[-1] if len(punches) >= 2 else None
    else:
        status = "ABSENT"
        in_time = None
        out_time = None

    punch_directions: dict[str, str] = {}
    direction_sets = group.get("directions") or {}
    for time_value, values in direction_sets.items():
        if time_value not in punches:
            continue
        unique = {value for value in values if value in ("IN", "OUT")}
        if len(unique) == 1:
            punch_directions[time_value] = next(iter(unique))
        elif unique and logger:
            logger.warning(
                "Conflicting directions %s for %s at %s on %s; direction not stored "
                "for that punch.",
                sorted(unique),
                group["machineUserId"],
                time_value,
                group["date"],
            )

    if punch_directions and punches and logger:
        missing = [time_value for time_value in punches if time_value not in punch_directions]
        if missing:
            logger.info(
                "Direction was provided for %s of %s punch(es) for %s on %s; "
                "earliest/latest times retained.",
                len(punch_directions),
                len(punches),
                group["machineUserId"],
                group["date"],
            )
        else:
            if punch_directions.get(punches[0]) != "IN":
                logger.warning(
                    "Punch direction sequence for %s on %s does not start with IN; "
                    "earliest/latest times retained and direction preserved.",
                    group["machineUserId"],
                    group["date"],
                )
            if len(punches) >= 2 and punch_directions.get(punches[-1]) != "OUT":
                logger.warning(
                    "Punch direction sequence for %s on %s does not end with OUT; "
                    "earliest/latest times retained and direction preserved.",
                    group["machineUserId"],
                    group["date"],
                )

    record = {
        "machineUserId": group["machineUserId"],
        "studentName": group["studentName"],
        "date": group["date"],
        "subjectId": group["subjectId"],
        "status": status,
        "inTime": in_time,
        "outTime": out_time,
        "punches": punches,
        "punchCount": len(punches),
        "groupKey": aggregate_group_key(
            group["machineUserId"], group["date"], group["subjectId"]
        ),
    }
    if punch_directions:
        record["punchDirections"] = punch_directions
    record["rowId"] = aggregate_fingerprint(record)
    return record


def aggregate_punch_rows(
    rows: Iterable[dict[str, Any]], logger: logging.Logger
) -> tuple[dict[str, dict[str, Any]], dict[str, int]]:
    stats = {"rows": 0, "invalid": 0, "groups": 0, "duplicateInFile": 0}
    groups: dict[str, dict[str, Any]] = {}

    for row in rows:
        stats["rows"] += 1
        parsed, errors, warnings = build_punch_row(row)
        for warning in warnings:
            logger.warning("Row %s: %s", row.get("_row_number", "?"), warning)
        if errors:
            stats["invalid"] += 1
            for message in errors:
                logger.warning(
                    "Row %s invalid: %s", row.get("_row_number", "?"), message
                )
            continue

        assert parsed is not None
        key = aggregate_group_key(
            parsed["machineUserId"], parsed["date"], parsed["subjectId"]
        )
        group = groups.get(key)
        if group is None:
            group = {
                "machineUserId": parsed["machineUserId"],
                "studentName": parsed["studentName"],
                "date": parsed["date"],
                "subjectId": None,  # daily model: subjects are not grouped/stored
                "punches": set(),
                "directions": {},
                "statuses": [],
                "rows": [],
            }
            groups[key] = group
        if parsed["studentName"] and not group["studentName"]:
            group["studentName"] = parsed["studentName"]
        group["punches"].update(parsed["punches"])
        for time_value, direction in parsed.get("directions", {}).items():
            group["directions"].setdefault(time_value, set()).add(direction)
        if parsed["explicitStatus"]:
            group["statuses"].append(parsed["explicitStatus"])
        group["rows"].append(parsed["rowNumber"])

    stats["groups"] = len(groups)
    return groups, stats


def prepare_aggregated_records(
    rows: Iterable[dict[str, Any]],
    state: "SyncState",
    logger: logging.Logger,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Builds one aggregated record per student/date/subject.

    A group whose exact punch set was already synced is skipped. When a later
    export adds a punch the fingerprint changes, so the backend receives the
    superset and updates its own Excel-synced record.
    """
    groups, stats = aggregate_punch_rows(rows, logger)
    stats.update({"alreadyProcessed": 0, "new": 0})
    records: list[dict[str, Any]] = []

    for group in groups.values():
        record = build_aggregate_record(group, logger)
        if state.is_processed(record["rowId"]):
            stats["alreadyProcessed"] += 1
            logger.debug(
                "Attendance for %s on %s already synced; skipping.",
                record["machineUserId"],
                record["date"],
            )
            continue
        records.append(record)
        stats["new"] += 1

    return records, stats


# ---------------------------------------------------------------------------
# Sync state
# ---------------------------------------------------------------------------


class SyncState:
    """Tracks processed record fingerprints so repeats are not re-submitted."""

    def __init__(self, path: Path):
        self.path = path
        self.data: dict[str, Any] = {
            "version": 1,
            "updatedAt": None,
            "processed": {},
        }
        if path.exists():
            try:
                loaded = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                raise ConfigError(
                    f"State file {path} is unreadable: {exc}. Move it aside to start fresh."
                ) from exc
            if isinstance(loaded, dict) and isinstance(loaded.get("processed"), dict):
                self.data = {
                    "version": loaded.get("version", 1),
                    "updatedAt": loaded.get("updatedAt"),
                    "processed": loaded["processed"],
                }

    @property
    def processed(self) -> dict[str, Any]:
        return self.data["processed"]

    def is_processed(self, fingerprint: str) -> bool:
        return fingerprint in self.processed

    def mark(
        self,
        fingerprint: str,
        status: str,
        *,
        group_key: str | None = None,
        **extra: Any,
    ) -> None:
        if group_key:
            # Keep one state entry per student/date/subject so the file does
            # not grow with every late punch; the newest punch set replaces
            # the previous one.
            for existing, entry in list(self.processed.items()):
                if isinstance(entry, dict) and entry.get("groupKey") == group_key:
                    del self.processed[existing]
        entry = {
            "status": status,
            "processedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
        }
        if group_key:
            entry["groupKey"] = group_key
        entry.update({key: value for key, value in extra.items() if value is not None})
        self.processed[fingerprint] = entry

    def forget_skipped(self) -> int:
        removable = [
            fingerprint
            for fingerprint, entry in self.processed.items()
            if entry.get("status") in SKIPPED_STATUSES
        ]
        for fingerprint in removable:
            del self.processed[fingerprint]
        return len(removable)

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.data["updatedAt"] = datetime.now().astimezone().isoformat(
            timespec="seconds"
        )
        tmp = self.path.with_name(self.path.name + ".tmp")
        tmp.write_text(
            json.dumps(self.data, indent=2, sort_keys=True), encoding="utf-8"
        )
        os.replace(tmp, self.path)


# ---------------------------------------------------------------------------
# Backend client
# ---------------------------------------------------------------------------


@dataclass
class BackendConfig:
    base_url: str
    device_id: str
    key: str
    timeout: float = 30.0
    max_retries: int = 3
    retry_delay: float = 2.0

    def __post_init__(self) -> None:
        # Credentials generated by this program are hex tokens with no
        # meaningful surrounding whitespace; strip padding from any source
        # (CLI, .env, environment) so it cannot cause an auth mismatch.
        self.base_url = (self.base_url or "").strip()
        self.device_id = (self.device_id or "").strip()
        self.key = (self.key or "").strip()


INVALID_CREDENTIALS_HINT = (
    " Check that ITI_BACKEND_URL points to the backend for the Firebase "
    "project where this device is registered, ITI_SYNC_DEVICE_ID matches "
    "the device_registrations document id, and ITI_SYNC_KEY matches that "
    "document's deviceKeyHash (re-seed or regenerate if it was created for "
    "a different key/project)."
)


class SyncClient:
    def __init__(self, config: BackendConfig, logger: logging.Logger):
        self.config = config
        self.logger = logger
        self.base_url = config.base_url.rstrip("/")

    def _request(self, path: str, data: dict[str, Any]) -> dict[str, Any]:
        body = json.dumps({"data": data}).encode("utf-8")
        request = urlrequest.Request(
            self.base_url + path,
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "X-Sync-Device-Id": self.config.device_id,
                "X-Sync-Key": self.config.key,
            },
        )
        with urlrequest.urlopen(request, timeout=self.config.timeout) as response:
            raw = response.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise BackendError(
                "Backend returned non-JSON content.", fatal=True
            ) from exc
        if isinstance(payload, dict) and "error" in payload:
            err = payload.get("error") or {}
            message = str(err.get("message") or "Backend rejected the request.")
            if message == "Invalid sync device credentials.":
                # The backend deliberately does not reveal whether the device
                # id exists or the key was wrong; hint at both checks here.
                message += INVALID_CREDENTIALS_HINT
            raise BackendError(message, fatal=True)
        if not isinstance(payload, dict) or not isinstance(payload.get("result"), dict):
            raise BackendError(
                "Backend response did not contain a result object.", fatal=True
            )
        return payload["result"]

    def _with_retries(self, send_fn: Any, label: str) -> dict[str, Any]:
        attempts = self.config.max_retries + 1
        last_error: BackendError | None = None
        for attempt in range(1, attempts + 1):
            try:
                return send_fn()
            except urlerror.HTTPError as exc:
                detail = exc.read().decode("utf-8", errors="replace")[:500]
                try:
                    exc.close()
                except Exception:
                    pass
                message = f"HTTP {exc.code} from backend: {detail}"
                if exc.code == 401 and "Invalid sync device credentials" in detail:
                    message += INVALID_CREDENTIALS_HINT
                if exc.code in (400, 401, 403, 404):
                    raise BackendError(message, fatal=True, status=exc.code) from exc
                last_error = BackendError(message, fatal=False, status=exc.code)
            except (
                urlerror.URLError,
                TimeoutError,
                OSError,
                httpclient.HTTPException,
            ) as exc:
                last_error = BackendError(
                    f"Could not reach backend at {self.config.base_url}: {exc}",
                    fatal=False,
                )
            if attempt < attempts:
                delay = self.config.retry_delay * (2 ** (attempt - 1))
                self.logger.warning(
                    "Attempt %s/%s failed for %s (%s). Retrying in %.1fs.",
                    attempt,
                    attempts,
                    label,
                    last_error,
                    delay,
                )
                time.sleep(delay)
        assert last_error is not None
        raise last_error

    def send(self, records: list[dict[str, Any]]) -> dict[str, Any]:
        return self._with_retries(
            lambda: self._request("/call/syncAttendance", {"records": records}),
            "attendance sync",
        )

    def preview_mapping(self, machine_user_ids: list[str]) -> dict[str, Any]:
        return self._with_retries(
            lambda: self._request(
                "/call/previewSyncMapping",
                {"machineUserIds": machine_user_ids},
            ),
            "student mapping preview",
        )

    def listStudentsUsingSync(self) -> dict[str, Any]:
        """List all students using sync device credentials.

        Does not require Principal Firebase credentials; uses the existing
        ITI_SYNC_DEVICE_ID and ITI_SYNC_KEY instead.
        """
        return self._with_retries(
            lambda: self._request("/call/listStudentsUsingSync", {}),
            "list students",
        )

    def getStudentAttendanceHistoryUsingSync(
        self, student_uid: str
    ) -> dict[str, Any]:
        """Read one student's attendance history using sync device credentials.

        Companion to listStudentsUsingSync for the Excel archive updater;
        the Principal-only getStudentAttendanceHistory callable is not used
        in sync-device mode.
        """
        return self._with_retries(
            lambda: self._request(
                "/call/getStudentAttendanceHistoryUsingSync",
                {"studentUid": student_uid},
            ),
            "student attendance history",
        )


# ---------------------------------------------------------------------------
# Sync execution
# ---------------------------------------------------------------------------


def setup_logger(log_file: Path, verbose: bool) -> logging.Logger:
    logger = logging.getLogger(PROGRAM)
    logger.setLevel(logging.DEBUG)
    for handler in logger.handlers[:]:
        try:
            handler.close()
        finally:
            logger.removeHandler(handler)
    logger.propagate = False

    formatter = logging.Formatter(
        "%(asctime)s %(levelname)-7s %(message)s", datefmt="%Y-%m-%d %H:%M:%S"
    )

    console = logging.StreamHandler(sys.stdout)
    console.setLevel(logging.DEBUG if verbose else logging.INFO)
    console.setFormatter(formatter)
    logger.addHandler(console)

    try:
        log_file.parent.mkdir(parents=True, exist_ok=True)
        file_handler = RotatingFileHandler(
            log_file, maxBytes=2_000_000, backupCount=5, encoding="utf-8"
        )
        file_handler.setLevel(logging.DEBUG)
        file_handler.setFormatter(formatter)
        logger.addHandler(file_handler)
    except OSError as exc:
        logger.warning("Could not open log file %s: %s", log_file, exc)

    return logger


def prepare_records(
    rows: Iterable[dict[str, Any]],
    state: SyncState,
    logger: logging.Logger,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    stats = {
        "rows": 0,
        "invalid": 0,
        "alreadyProcessed": 0,
        "duplicateInFile": 0,
        "new": 0,
    }
    new_records: list[dict[str, Any]] = []
    in_file: set[str] = set()

    for row in rows:
        stats["rows"] += 1
        record, errors, warnings = build_record(row)
        for warning in warnings:
            logger.warning("Row %s: %s", row.get("_row_number", "?"), warning)
        if errors:
            stats["invalid"] += 1
            for message in errors:
                logger.warning(
                    "Row %s invalid: %s", row.get("_row_number", "?"), message
                )
            continue

        assert record is not None
        fingerprint = record["rowId"]
        if fingerprint in in_file:
            stats["duplicateInFile"] += 1
            logger.info(
                "Row %s duplicates an earlier row in this workbook; skipping.",
                row.get("_row_number", "?"),
            )
            continue
        in_file.add(fingerprint)

        if state.is_processed(fingerprint):
            stats["alreadyProcessed"] += 1
            logger.debug(
                "Row %s already processed; skipping.", row.get("_row_number", "?")
            )
            continue

        new_records.append(record)
        stats["new"] += 1

    return new_records, stats


def apply_results(
    records: list[dict[str, Any]],
    result: dict[str, Any],
    state: SyncState,
    logger: logging.Logger,
) -> dict[str, int]:
    by_row_id = {
        entry.get("rowId"): entry
        for entry in result.get("results", [])
        if isinstance(entry, dict)
    }
    counts = {
        "synced": 0,
        "updated": 0,
        "duplicate": 0,
        "manual_conflict": 0,
        "rejected": 0,
        "error": 0,
    }

    for record in records:
        fingerprint = record["rowId"]
        entry = by_row_id.get(fingerprint)
        if entry is None:
            # No per-row result: leave unprocessed so it is retried.
            counts["error"] += 1
            logger.error(
                "No result for row %s; it will be retried.", record["machineUserId"]
            )
            continue

        status = str(entry.get("status") or "error")
        if status in ("synced", "updated"):
            counts[status] += 1
            state.mark(
                fingerprint,
                status,
                group_key=record.get("groupKey"),
                studentUid=entry.get("studentUid"),
                attendanceRecordId=entry.get("attendanceRecordId"),
            )
            logger.info(
                "%s %s on %s -> %s",
                "Updated" if status == "updated" else "Synced",
                record["machineUserId"],
                record["date"],
                entry.get("attendanceRecordId"),
            )
        elif status in DONE_STATUSES:
            if status == "duplicate":
                counts["duplicate"] += 1
            elif status == "manual_conflict":
                counts["manual_conflict"] += 1
            else:
                counts["rejected"] += 1
            reason = entry.get("reason") or ", ".join(entry.get("errors", [])) or status
            state.mark(
                fingerprint,
                status,
                group_key=record.get("groupKey"),
                studentUid=entry.get("studentUid"),
                attendanceRecordId=entry.get("attendanceRecordId"),
                reason=reason,
            )
            log = logger.warning if status != "duplicate" else logger.info
            log(
                "%s for %s on %s: %s",
                status.replace("_", " ").capitalize(),
                record["machineUserId"],
                record["date"],
                reason,
            )
        else:
            counts["error"] += 1
            logger.error(
                "Transient error for %s on %s; it will be retried.",
                record["machineUserId"],
                record["date"],
            )

    return counts


def update_archive_after_sync(
    chunk: list[dict[str, Any]],
    result: dict[str, Any],
    args: argparse.Namespace,
    logger: logging.Logger,
    client: Any | None = None,
) -> None:
    """Secondary local Excel archive update after a successful Firestore sync.

    Firestore already has the authoritative data. Archive failures are logged
    separately and never influence sync status, state, or exit codes.
    """
    archive_logger = logger.getChild("archive")
    try:
        from student_attendance_archive import (
            SUCCESS_STATUSES,
            update_student_archives,
        )

        by_row_id = {
            entry.get("rowId"): entry
            for entry in (result.get("results") or [])
            if isinstance(entry, dict)
        }
        successful_entries = []
        for record in chunk or []:
            entry = by_row_id.get(record.get("rowId"))
            if not entry or str(entry.get("status") or "") not in SUCCESS_STATUSES:
                continue
            if not entry.get("studentUid"):
                continue
            successful_entries.append(
                {
                    "status": entry.get("status"),
                    "studentUid": entry.get("studentUid"),
                    "date": record.get("date"),
                    "checkInTime": record.get("inTime"),
                    "checkOutTime": record.get("outTime"),
                }
            )
        if not successful_entries:
            return
        updated = update_student_archives(
            backend_url=args.backend_url,
            successful_entries=successful_entries,
            logger=archive_logger,
            sync_client=client,
        )
        archive_logger.info(
            "Student attendance archive update completed: %s workbook(s) updated.",
            updated,
        )
    except Exception as exc:
        archive_logger.error("Student attendance archive update error: %s", exc)


def load_rows_with_retry(
    path: Path,
    logger: logging.Logger,
    *,
    layout: ColumnLayout | None = None,
    attempts: int = 3,
    base_delay: float = 0.5,
) -> list[dict[str, Any]]:
    """Opens the workbook, retrying while Excel or antivirus holds a lock.

    A partially written workbook fails to load (openpyxl/zip error) and is
    retried with backoff. The caller still receives WorkbookError after the
    last attempt, so watch mode can keep the file pending and try again.
    """
    last_error: WorkbookError | None = None
    for attempt in range(1, max(1, attempts) + 1):
        try:
            return load_rows(path, layout=layout, logger=logger)
        except WorkbookError as exc:
            last_error = exc
            if attempt >= attempts:
                break
            delay = min(base_delay * (2 ** (attempt - 1)), 8.0)
            logger.warning(
                "Workbook temporarily unavailable (attempt %s/%s): %s",
                attempt,
                attempts,
                exc,
            )
            if delay:
                time.sleep(delay)
    assert last_error is not None
    raise last_error


def run_sync(args: argparse.Namespace, logger: logging.Logger) -> int:
    excel_path = Path(args.excel).expanduser()
    try:
        layout = resolve_layout(args, logger)
        rows = load_rows_with_retry(excel_path, logger, layout=layout)
    except (ConfigError, WorkbookError) as exc:
        logger.error("%s", exc)
        return 1

    logger.info("Read %s worksheet row(s) from %s", len(rows), excel_path.name)

    state = SyncState(Path(args.state_file).expanduser())
    if args.retry_skipped:
        removed = state.forget_skipped()
        logger.info("Cleared %s previously skipped row(s) from state.", removed)
        if removed and not args.dry_run:
            state.save()
        elif removed:
            logger.info("[dry-run] skipped rows cleared in memory only; state not changed.")

    new_records, stats = prepare_aggregated_records(rows, state, logger)
    logger.info(
        "Rows: %s total, %s invalid, %s attendance group(s), %s already synced, %s new/changed.",
        stats["rows"],
        stats["invalid"],
        stats["groups"],
        stats["alreadyProcessed"],
        stats["new"],
    )

    if args.dry_run:
        for record in new_records:
            logger.info(
                "[dry-run] would send: id=%s date=%s in=%s out=%s punches=%s "
                "directions=%s status=%s subject=%s",
                record["machineUserId"],
                record["date"],
                record.get("inTime"),
                record.get("outTime"),
                record.get("punches"),
                record.get("punchDirections") or {},
                record["status"],
                record.get("subjectId"),
            )
        logger.info("[dry-run] no request sent and state was not changed.")
        return 0

    if not new_records:
        logger.info("Nothing new to sync.")
        return 0

    client = SyncClient(
        BackendConfig(
            base_url=args.backend_url,
            device_id=args.device_id,
            key=args.key,
            timeout=args.timeout,
            max_retries=args.max_retries,
            retry_delay=args.retry_delay,
        ),
        logger,
    )

    total = {
        "synced": 0,
        "updated": 0,
        "duplicate": 0,
        "manual_conflict": 0,
        "rejected": 0,
        "error": 0,
    }
    for start in range(0, len(new_records), MAX_BATCH):
        chunk = new_records[start : start + MAX_BATCH]
        logger.info(
            "Sending batch %s-%s of %s record(s) to %s",
            start + 1,
            start + len(chunk),
            len(new_records),
            args.backend_url,
        )
        try:
            result = client.send(chunk)
        except BackendError as exc:
            logger.error("Sync failed: %s", exc)
            state.save()
            if exc.fatal:
                logger.error(
                    "This failure looks permanent (authentication/configuration); "
                    "rows were left pending. Fix it, then run again."
                )
                return 4
            return 2

        counts = apply_results(chunk, result, state, logger)
        for key, value in counts.items():
            total[key] += value
        state.save()
        # Secondary local archive only; Firestore sync is already complete.
        update_archive_after_sync(chunk, result, args, logger, client)

    logger.info(
        "Batch complete: %s synced, %s updated, %s duplicate, %s manual conflict, "
        "%s rejected, %s transient error.",
        total["synced"],
        total["updated"],
        total["duplicate"],
        total["manual_conflict"],
        total["rejected"],
        total["error"],
    )

    if total["error"] > 0:
        return 2
    if getattr(args, "fail_on_rejected", False) and (
        total["rejected"] > 0 or stats["invalid"] > 0
    ):
        return 3
    return 0


# ---------------------------------------------------------------------------
# Student mapping report (Phase 3)
# ---------------------------------------------------------------------------

MAPPING_SUMMARY_STATUS = {
    "matched": "matched",
    "unmatched": "unmatched",
    "unknown_student": "unmatched",
    "ambiguous": "ambiguous",
    "ambiguous_student": "ambiguous",
    "inactive": "inactive",
    "inactive_student": "inactive",
    "invalid": "invalid",
}


def collect_machine_user_ids(
    rows: Iterable[dict[str, Any]],
) -> tuple[dict[str, list[Any]], list[Any]]:
    """Returns unique workbook machine ids -> row numbers, plus rows without one."""
    ids: dict[str, list[Any]] = {}
    missing_rows: list[Any] = []
    for row in rows:
        raw = cell_to_str(row.get("machine user id")).strip()
        if not raw:
            missing_rows.append(row.get("_row_number", "?"))
            continue
        ids.setdefault(raw, []).append(row.get("_row_number", "?"))
    return ids, missing_rows


def write_mapping_report(
    destination: str, report: dict[str, Any], logger: logging.Logger
) -> int:
    text = json.dumps(report, indent=2, sort_keys=False) + "\n"
    if destination == "-":
        # A stdout report is intentionally machine-readable; log lines may
        # still appear around it, so redirect the log file when parsing it.
        print(text, end="")
        return 0
    path = Path(destination).expanduser()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    except OSError as exc:
        logger.error("Could not write mapping report %s: %s", path, exc)
        return 1
    logger.info("Mapping report written to %s", path)
    return 0


def run_mapping_report(args: argparse.Namespace, logger: logging.Logger) -> int:
    """Read-only mapping preview: resolves workbook ids to students.

    Uses the backend's authenticated preview endpoint. It never writes
    attendance, state or student records.
    """
    excel_path = Path(args.excel).expanduser()
    try:
        layout = resolve_layout(args, logger)
        rows = load_rows_with_retry(excel_path, logger, layout=layout)
    except (ConfigError, WorkbookError) as exc:
        logger.error("%s", exc)
        return 1

    logger.info(
        "Read %s worksheet row(s) from %s for the mapping report.",
        len(rows),
        excel_path.name,
    )
    machine_ids, missing_rows = collect_machine_user_ids(rows)
    if missing_rows:
        logger.warning(
            "%s worksheet row(s) have no Machine User ID: %s",
            len(missing_rows),
            ", ".join(str(value) for value in missing_rows[:20]),
        )

    summary = {
        "matched": 0,
        "unmatched": 0,
        "ambiguous": 0,
        "inactive": 0,
        "invalid": 0,
        "missingMachineUserIdRows": len(missing_rows),
    }
    report: dict[str, Any] = {
        "generatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
        "excel": str(excel_path),
        "backendUrl": args.backend_url,
        "layoutFile": getattr(args, "layout_file", None),
        "total": 0,
        "summary": summary,
        "results": [],
        "missingMachineUserIdRows": missing_rows,
        "notes": (
            "Read-only mapping preview. No attendance, state or student "
            "records were changed. Student names are never used for matching."
        ),
    }

    if machine_ids:
        client = SyncClient(
            BackendConfig(
                base_url=args.backend_url,
                device_id=args.device_id,
                key=args.key,
                timeout=args.timeout,
                max_retries=args.max_retries,
                retry_delay=args.retry_delay,
            ),
            logger,
        )
        try:
            result = client.preview_mapping(list(machine_ids))
        except BackendError as exc:
            logger.error("Mapping preview failed: %s", exc)
            if exc.fatal:
                logger.error(
                    "The mapping preview was permanently rejected; no data was changed."
                )
                return 4
            return 2

        backend_results = result.get("results")
        if not isinstance(backend_results, list):
            backend_results = []
        by_id: dict[str, dict[str, Any]] = {}
        for entry in backend_results:
            if isinstance(entry, dict) and isinstance(entry.get("machineUserId"), str):
                by_id[entry["machineUserId"]] = entry

        entries: list[dict[str, Any]] = []
        for machine_id, row_numbers in machine_ids.items():
            entry = dict(by_id.get(machine_id) or {})
            entry.setdefault("machineUserId", machine_id)
            entry["workbookRows"] = row_numbers
            mapping_status = MAPPING_SUMMARY_STATUS.get(
                str(entry.get("status") or "unmatched"), "unmatched"
            )
            entry["status"] = mapping_status
            summary[mapping_status] += 1
            entries.append(entry)
        report["results"] = entries
        report["total"] = len(entries)
        report["summary"] = summary

    logger.info(
        "Mapping report: %s matched, %s unmatched, %s ambiguous, %s inactive, "
        "%s invalid, %s row(s) without an ID.",
        summary["matched"],
        summary["unmatched"],
        summary["ambiguous"],
        summary["inactive"],
        summary["invalid"],
        summary["missingMachineUserIdRows"],
    )

    destination = getattr(args, "mapping_report", None)
    if not destination:
        logger.error("No --mapping-report destination was supplied.")
        return 1
    if write_mapping_report(destination, report, logger) != 0:
        return 1

    problems = (
        summary["unmatched"]
        + summary["ambiguous"]
        + summary["inactive"]
        + summary["invalid"]
        + summary["missingMachineUserIdRows"]
    )
    return 3 if problems else 0


def file_signature(path: Path) -> tuple[int, int] | None:
    try:
        stat = path.stat()
        return (stat.st_mtime_ns, stat.st_size)
    except OSError:
        return None


class WorkbookWatcher:
    """Polls the workbook and syncs only after its signature settles.

    Handles Excel/antivirus locks by keeping the change pending and retrying
    with exponential backoff. The last successfully synced signature is only
    advanced after a handled run, so a crash or failed sync is retried.
    """

    def __init__(
        self,
        args: argparse.Namespace,
        logger: logging.Logger,
        *,
        sync_fn: Any | None = None,
        sleep_fn: Any = time.sleep,
    ):
        self.args = args
        self.logger = logger
        self.sync_fn = sync_fn or run_sync
        self.sleep = sleep_fn
        self.path = Path(args.excel).expanduser()
        self.last_signature: tuple[int, int] | None = None
        self.consecutive_failures = 0

    def step(self) -> str:
        signature = file_signature(self.path)
        if signature is None:
            self.logger.debug("Workbook %s is not available; waiting.", self.path)
            return "waiting"
        if signature == self.last_signature:
            return "unchanged"

        # Wait one settle window and re-check: a writer may still be appending.
        settle = max(0.0, min(float(self.args.interval), 2.0))
        if settle:
            self.sleep(settle)
        stable = file_signature(self.path)
        if stable != signature:
            self.logger.info(
                "Workbook %s is still being written; waiting.", self.path.name
            )
            return "changing"

        self.logger.info("Change detected in %s; starting sync.", self.path.name)
        code = self.sync_fn(self.args, self.logger)
        if code in (0, 3):
            self.last_signature = stable
            self.consecutive_failures = 0
            return "synced" if code == 0 else "rejected"
        if code == 4:
            self.logger.error(
                "Stopping watch mode: authentication/configuration failure (exit 4)."
            )
            return "fatal"

        self.consecutive_failures += 1
        delay = min(
            max(float(self.args.interval), 1.0)
            * (2 ** (self.consecutive_failures - 1)),
            60.0,
        )
        self.logger.warning(
            "Sync did not complete (exit %s); workbook left pending. "
            "Retrying in %.1fs.",
            code,
            delay,
        )
        self.sleep(delay)
        return "retry"

    def run(self, max_steps: int | None = None) -> int:
        self.logger.info(
            "Watching %s every %.0f second(s). Press Ctrl+C to stop.",
            self.path,
            self.args.interval,
        )
        steps = 0
        while max_steps is None or steps < max_steps:
            outcome = self.step()
            if outcome == "fatal":
                return 4
            if outcome != "retry":
                self.sleep(self.args.interval)
            steps += 1
        return 0


def watch(
    args: argparse.Namespace,
    logger: logging.Logger,
    *,
    sync_fn: Any | None = None,
    sleep_fn: Any = time.sleep,
) -> int:
    return WorkbookWatcher(
        args, logger, sync_fn=sync_fn, sleep_fn=sleep_fn
    ).run()


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def load_dotenv(path: Path) -> None:
    """Loads simple KEY=VALUE lines from .env without overriding real env vars.

    Tolerates the mistakes Windows editors commonly introduce: a UTF-8 BOM,
    CRLF line endings, surrounding quotes (with padding inside them),
    `export KEY=...` prefixes and trailing ` # comment` text on unquoted
    values. Generated sync keys are hex and device ids/URLs contain no `#`
    or spaces, so stripping an inline comment can never corrupt a valid
    credential. A non-empty real environment variable still wins over .env
    (with a warning when the two disagree); an empty one is filled from .env.
    Values themselves are never logged.
    """
    if not path.exists():
        return
    try:
        lines = path.read_text(encoding="utf-8-sig").splitlines()
    except OSError:
        return
    logger = logging.getLogger(PROGRAM)
    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        if stripped.startswith("export "):
            stripped = stripped[len("export ") :].lstrip()
        key, _, value = stripped.partition("=")
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] in "\"'":
            quote = value[0]
            end = value.find(quote, 1)
            value = value[1:end].strip() if end > 0 else value.strip(quote)
        else:
            value = re.split(r"\s+#", value, maxsplit=1)[0].strip()
            value = value.strip('"').strip("'")
        if not key:
            continue
        existing = os.environ.get(key)
        if existing:
            if existing != value:
                logger.warning(
                    "%s is set in the environment and takes precedence over "
                    ".env; if authentication fails, check for a stale value.",
                    key,
                )
            continue
        os.environ[key] = value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Sync eSSL Excel attendance exports to the ITI attendance backend.",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--excel", default=str(DEFAULT_EXCEL), help="Excel workbook path.")
    parser.add_argument(
        "--layout-file",
        default=os.environ.get("ITI_SYNC_LAYOUT_FILE"),
        help="Optional JSON file with extra column aliases / header settings.",
    )
    parser.add_argument(
        "--mapping-report",
        metavar="PATH",
        default=None,
        help=(
            "Write a read-only machine-id mapping report (JSON) and exit. "
            "Use '-' for stdout; exits 3 when any id is unmatched/ambiguous/"
            "inactive/invalid or a row has no id."
        ),
    )
    parser.add_argument(
        "--backend-url",
        default=os.environ.get("ITI_BACKEND_URL", "http://127.0.0.1:8081"),
        help="Backend base URL.",
    )
    parser.add_argument(
        "--device-id",
        default=os.environ.get("ITI_SYNC_DEVICE_ID"),
        help="Registered sync device id (or ITI_SYNC_DEVICE_ID).",
    )
    parser.add_argument(
        "--key",
        default=os.environ.get("ITI_SYNC_KEY"),
        help="Sync key (prefer ITI_SYNC_KEY; the value is never logged).",
    )
    parser.add_argument(
        "--state-file",
        default=os.environ.get("ITI_SYNC_STATE_FILE", str(DEFAULT_STATE_FILE)),
        help="Processed-record state file.",
    )
    parser.add_argument(
        "--log-file",
        default=os.environ.get("ITI_SYNC_LOG_FILE", str(DEFAULT_LOG_FILE)),
        help="Log file path.",
    )
    parser.add_argument("--timeout", type=float, default=30.0, help="HTTP timeout seconds.")
    parser.add_argument(
        "--max-retries", type=int, default=3, help="Retries for transient backend errors."
    )
    parser.add_argument(
        "--retry-delay", type=float, default=2.0, help="Base retry delay seconds."
    )
    parser.add_argument("--watch", action="store_true", help="Keep polling the workbook.")
    parser.add_argument(
        "--interval", type=float, default=30.0, help="Watch poll interval seconds."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate and print without sending or changing state.",
    )
    parser.add_argument(
        "--retry-skipped",
        action="store_true",
        help="Retry rows previously rejected as invalid/unknown/inactive.",
    )
    parser.add_argument(
        "--fail-on-rejected",
        action="store_true",
        help="Exit 3 when any row is invalid or rejected.",
    )
    parser.add_argument(
        "--generate-device-key",
        action="store_true",
        help="Generate a new sync key and its Firestore hash, then exit.",
    )
    parser.add_argument("--verbose", action="store_true", help="Verbose console logging.")
    return parser


def main(argv: list[str] | None = None) -> int:
    load_dotenv(BASE_DIR / ".env")
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.generate_device_key:
        key = secrets.token_hex(32)
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        print("Generated sync key (store it securely; do not commit it):")
        print(f"  ITI_SYNC_KEY={key}")
        print("Firestore device_registrations document fields:")
        print("  isActive: true")
        print("  purpose: EXCEL_SYNC")
        print(f"  deviceKeyHash: {digest}")
        return 0

    if args.device_id:
        args.device_id = args.device_id.strip()
    if args.key:
        args.key = args.key.strip()

    logger = setup_logger(Path(args.log_file).expanduser(), args.verbose)

    if args.interval <= 0 or args.timeout <= 0 or args.max_retries < 0:
        logger.error("--interval/--timeout must be > 0 and --max-retries must be >= 0.")
        return 1

    if not args.dry_run or args.mapping_report:
        if not args.device_id:
            logger.error(
                "No sync device id. Set ITI_SYNC_DEVICE_ID or pass --device-id."
            )
            return 1
        if not args.key:
            logger.error("No sync key. Set ITI_SYNC_KEY or pass --key.")
            return 1

    if args.watch and args.dry_run:
        logger.error("--watch cannot be combined with --dry-run.")
        return 1

    if args.watch and args.mapping_report:
        logger.error("--watch cannot be combined with --mapping-report.")
        return 1

    if args.mapping_report:
        try:
            return run_mapping_report(args, logger)
        except ConfigError as exc:
            logger.error("%s", exc)
            return 1

    if args.watch:
        try:
            return watch(args, logger)
        except KeyboardInterrupt:
            logger.info("Stopped by user.")
            return 0
        except ConfigError as exc:
            logger.error("%s", exc)
            return 1

    try:
        return run_sync(args, logger)
    except ConfigError as exc:
        logger.error("%s", exc)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
