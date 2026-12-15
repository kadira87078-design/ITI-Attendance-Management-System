#!/usr/bin/env python3
"""Daily Attendance Excel -> Firestore sync CLI.

Workflow (mirrors student_master_sync.py):
  1. Read the DailyAttendance sheet (one date, one row per student).
  2. Validate rows locally (duplicates, statuses, blank times/status).
  3. Preview student identity with previewStudentMapping, and - when
     operator user credentials are configured - cross-check Trade/Batch
     against the Student Master roster (listStudents).
  4. Dry-run stops here (zero writes). Otherwise ask for YES confirmation.
  5. Sync in chunks via the existing syncAttendance endpoint (device auth),
     then write an Excel report (Summary + RowResults).

Attendance is stored once per student per day by the backend; rerunning is
safe (backend returns duplicates / superset-updates only). Exit codes:
0 clean/cancelled, 1 workbook/config error, 2 transient backend failure,
3 row issues present, 4 auth rejected.
"""

from __future__ import annotations

import argparse
import os
import sys
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from generate_student_master import ExportError, call_backend, fetch_all_students, obtain_id_token  # noqa: E402
from sync_attendance import (  # noqa: E402
    BASE_DIR,
    BackendConfig,
    BackendError,
    SyncClient,
    aggregate_group_key,
    aggregate_punch_rows,
    build_aggregate_record,
    build_punch_row,
    cell_to_str,
    load_dotenv,
    setup_logger,
)

SHEET_NAME = "DailyAttendance"
REQUIRED_COLUMNS = ["Roll Number", "Student Name", "Date", "In-Time", "Out-Time", "Status"]
OPTIONAL_COLUMNS = ["Trade", "Batch"]
COLUMN_TO_FIELD = {
    "Roll Number": "rollNumber",
    "Student Name": "name",
    "Trade": "tradeId",
    "Batch": "batchId",
    "Date": "date",
    "In-Time": "inTime",
    "Out-Time": "outTime",
    "Status": "status",
}
PREVIEW_ENDPOINT = "/call/previewStudentMapping"
SYNC_ENDPOINT = "/call/syncAttendance"
ISSUE_STATUSES = {"duplicate", "invalid", "ambiguous", "unknown", "inactive", "failed", "manual_conflict", "error"}


class WorkbookStructureError(Exception):
    """The workbook cannot be used at all (missing sheet/columns/dates)."""


def read_daily_workbook(path: Path) -> tuple[list[dict], list[str]]:
    """Reads DailyAttendance rows into canonical dicts for build_punch_row.

    Returns (rows, warnings); each row carries _rowNumber/_roll/_name/
    _trade/_batch metadata. Structural problems raise WorkbookStructureError.
    """
    if not path.exists():
        raise WorkbookStructureError(f"Excel file not found: {path}")
    try:
        workbook = load_workbook(path, read_only=True, data_only=True)
    except Exception as exc:
        raise WorkbookStructureError(f"Could not open {path.name}: {exc}") from exc

    try:
        warnings: list[str] = []
        if SHEET_NAME not in workbook.sheetnames:
            raise WorkbookStructureError(
                f"Missing worksheet {SHEET_NAME!r} (found: {', '.join(workbook.sheetnames) or 'none'})."
            )
        if "README" not in workbook.sheetnames:
            warnings.append(f"Worksheet 'README' is missing (expected from the generator).")
        sheet = workbook[SHEET_NAME]
        rows_iter = sheet.iter_rows(values_only=True)
        try:
            header_row = next(rows_iter)
        except StopIteration:
            raise WorkbookStructureError(f"{path.name} is empty (no header row).") from None

        canonical = {name.lower(): name for name in REQUIRED_COLUMNS + OPTIONAL_COLUMNS}
        column_index: dict[str, int] = {}
        for index, raw in enumerate(header_row):
            label = cell_to_str(raw).strip()
            if not label:
                continue
            name = canonical.get(label.lower())
            if name is None:
                warnings.append(f"Unknown column {label!r} will be ignored.")
                continue
            if name in column_index:
                raise WorkbookStructureError(f"Duplicate column {name!r} in the header row.")
            column_index[name] = index

        missing = [name for name in REQUIRED_COLUMNS if name not in column_index]
        if missing:
            raise WorkbookStructureError(f"{path.name} is missing required column(s): {', '.join(missing)}.")
        if "Trade" not in column_index or "Batch" not in column_index:
            warnings.append("Trade/Batch columns are absent; master cross-check is limited to identity.")

        rows: list[dict] = []
        for row_number, values in enumerate(rows_iter, start=2):
            values = values or ()

            def _cell(column: str):
                idx = column_index.get(column)
                return values[idx] if idx is not None and idx < len(values) else None

            raw_values = [_cell(name) for name in REQUIRED_COLUMNS + OPTIONAL_COLUMNS]
            if all(cell_to_str(v).strip() == "" for v in raw_values):
                continue
            roll = cell_to_str(_cell("Roll Number")).strip().upper()
            rows.append(
                {
                    "_row_number": row_number,
                    "_rowNumber": row_number,
                    "_roll": roll,
                    "_name": cell_to_str(_cell("Student Name")).strip(),
                    "_trade": cell_to_str(_cell("Trade")).strip() if "Trade" in column_index else "",
                    "_batch": cell_to_str(_cell("Batch")).strip() if "Batch" in column_index else "",
                    "machine user id": roll,
                    "student name": cell_to_str(_cell("Student Name")).strip(),
                    "attendance date": _cell("Date"),
                    "in time": _cell("In-Time"),
                    "out time": _cell("Out-Time"),
                    "status": cell_to_str(_cell("Status")).strip() or None,
                }
            )
        return rows, warnings
    finally:
        workbook.close()


def parse_and_validate(rows: list[dict]):
    """Local validation via the existing parser. Returns (parsed, results).

    parsed entries are build_punch_row outputs enriched with _trade/_batch.
    results are invalid/duplicate report entries (row-wise, never skipped).
    """
    parsed: list[dict] = []
    results: list[dict] = []
    seen_rolls: dict[str, int] = {}
    dates: set[str] = set()

    for row in rows:
        row_number = row["_rowNumber"]
        roll = row["_roll"]
        parsed_row, errors, _warnings = build_punch_row(row)
        if errors:
            # Duplicate roll within the file is reported as duplicate when
            # that is the only problem class; all other parse failures are
            # invalid. build_punch_row already rejects bad dates/times,
            # ABSENT-with-times, missing times+status, bad machine ids.
            status = "duplicate" if roll and roll in seen_rolls and not errors else "invalid"
            if roll and roll in seen_rolls and status == "invalid":
                status = "duplicate"
            results.append(
                {
                    "rowNumber": row_number,
                    "rollNumber": roll,
                    "name": row["_name"],
                    "status": status,
                    "reason": " ".join(errors),
                    "uid": "",
                }
            )
            continue
        if roll in seen_rolls:
            results.append(
                {
                    "rowNumber": row_number,
                    "rollNumber": roll,
                    "name": row["_name"],
                    "status": "duplicate",
                    "reason": f"Duplicate roll number within file (first seen on row {seen_rolls[roll]}).",
                    "uid": "",
                }
            )
            continue
        seen_rolls[roll] = row_number
        dates.add(parsed_row["date"])
        parsed.append({**parsed_row, "_trade": row["_trade"], "_batch": row["_batch"], "_roll": roll})

    if len(dates) > 1:
        raise WorkbookStructureError(
            f"DailyAttendance must contain a single date (found: {', '.join(sorted(dates))})."
        )
    return parsed, results


def cross_check_roster(parsed: list[dict], roster_map: dict | None):
    """Returns (kept, extra_results). With no roster, rows pass with a warning
    handled by the caller; with a roster, Trade/Batch mismatches are invalid."""
    if not roster_map:
        return parsed, []
    kept: list[dict] = []
    extra: list[dict] = []
    for entry in parsed:
        roll = entry["_roll"]
        master = roster_map.get(roll)
        reasons = []
        if master is None:
            reasons.append("Roll number not found in Student Master roster.")
        else:
            if entry.get("_trade") and master.get("tradeId") and entry["_trade"].upper() != str(master["tradeId"]).upper():
                reasons.append(f"Trade {entry['_trade']!r} does not match master trade {master['tradeId']!r}.")
            if entry.get("_batch") and master.get("batchId") and entry["_batch"] != str(master["batchId"]):
                reasons.append(f"Batch {entry['_batch']!r} does not match master batch {master['batchId']!r}.")
        if reasons:
            extra.append(
                {
                    "rowNumber": entry["rowNumber"],
                    "rollNumber": roll,
                    "name": entry["studentName"],
                    "status": "invalid",
                    "reason": " ".join(reasons),
                    "uid": (master or {}).get("uid", ""),
                }
            )
        else:
            kept.append(entry)
    return kept, extra


def summarize(results: list[dict]) -> dict[str, int]:
    summary = {
        "synced": 0, "updated": 0, "unchanged": 0, "duplicate": 0,
        "manual_conflict": 0, "unknown": 0, "ambiguous": 0,
        "inactive": 0, "invalid": 0, "failed": 0,
    }
    for result in results:
        status = result.get("status") or "failed"
        summary[status if status in summary else "failed"] += 1
    return summary


def write_report(path: Path, *, mode: str, excel_path: Path, summary: dict, results: list[dict]) -> Path:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Summary"
    sheet.append(["Daily Attendance Sync Report"])
    sheet.append(["Mode", mode])
    sheet.append(["Excel", str(excel_path)])
    sheet.append(["Generated At", datetime.now().astimezone().isoformat(timespec="seconds")])
    sheet.append([])
    sheet.append(["Metric", "Count"])
    for cell in sheet[6]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2563EB")
    for key, value in summary.items():
        sheet.append([key, value])
    sheet.append(["total", sum(summary.values())])
    sheet.column_dimensions["A"].width = 22
    sheet.column_dimensions["B"].width = 70

    detail = workbook.create_sheet("RowResults")
    detail.append(["Row", "Roll Number", "Student Name", "Result", "Reason", "Student UID"])
    for cell in detail[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2563EB")
    for result in results:
        detail.append(
            [
                result.get("rowNumber"),
                result.get("rollNumber", ""),
                result.get("name", ""),
                result.get("status", ""),
                result.get("reason", ""),
                result.get("uid", ""),
            ]
        )
    detail.freeze_panes = "A2"
    detail.auto_filter.ref = detail.dimensions
    for index, width in enumerate([8, 16, 26, 18, 60, 28], start=1):
        detail.column_dimensions[get_column_letter(index)].width = width

    path.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(path)
    return path


def default_report_path() -> Path:
    stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    return BASE_DIR / "daily_attendance_reports" / f"DailyAttendanceSyncReport_{stamp}.xlsx"


def execute(
    excel_path: Path,
    *,
    dry_run: bool,
    assume_yes: bool,
    chunk_size: int,
    client,
    confirm_fn,
    logger,
    report_path: Path | None = None,
    roster_map: dict | None = None,
) -> int:
    rows, warnings = read_daily_workbook(excel_path)
    for warning in warnings:
        logger.warning("%s", warning)
    parsed, local_results = parse_and_validate(rows)

    if roster_map is None:
        logger.warning("Trade/Batch master cross-check skipped (no roster supplied).")
    parsed, roster_results = cross_check_roster(parsed, roster_map)
    local_results = local_results + roster_results

    # Identity preview via the existing device-authenticated endpoint.
    preview_by_roll: dict[str, dict] = {}
    unique_rolls = sorted({entry["_roll"] for entry in parsed})
    if unique_rolls:
        preview = client.preview_mapping(unique_rolls)
        for entry in preview.get("results") or []:
            if isinstance(entry, dict) and entry.get("machineUserId"):
                preview_by_roll[entry["machineUserId"]] = entry

    ready: list[dict] = []
    blocked_results: list[dict] = []
    for entry in parsed:
        roll = entry["_roll"]
        identity = preview_by_roll.get(roll)
        if identity is None:
            blocked_results.append({**_base_result(entry), "status": "failed", "reason": "No identity preview result returned."})
            continue
        istatus = identity.get("status")
        if istatus == "matched":
            ready.append(entry)
        else:
            mapped = {
                "unknown_student": "unknown",
                "ambiguous_student": "ambiguous",
                "inactive": "inactive",
                "inactive_student": "inactive",
                "invalid": "invalid",
            }.get(istatus, "failed")
            blocked_results.append(
                {
                    **_base_result(entry),
                    "status": mapped,
                    "reason": identity.get("reason") or f"Student identity check: {istatus}.",
                    "uid": identity.get("studentUid") or "",
                }
            )

    # Aggregate with the existing parser pipeline (one group per roll/date).
    groups, _stats = aggregate_punch_rows(
        [
            {
                "_row_number": e["rowNumber"],
                "machine user id": e["_roll"],
                "student name": e["studentName"],
                "attendance date": e["date"],
                "in time": e["punches"][0] if e["punches"] else None,
                "out time": e["punches"][-1] if len(e["punches"]) >= 2 else None,
                "status": e["explicitStatus"],
            }
            for e in ready
        ],
        logger,
    ) if ready else ({}, {})
    records = [build_aggregate_record(group, logger) for group in groups.values()]
    record_meta = {
        record["rowId"]: next(e for e in ready if e["_roll"] == record["machineUserId"])
        for record in records
    }

    report_path = report_path or default_report_path()
    issue_results = local_results + blocked_results

    if dry_run:
        planned = [
            {**_base_result(record_meta[r["rowId"]]), "status": "ready", "reason": "Would sync (preview matched)."}
            for r in records
        ]
        all_results = issue_results + planned
        summary = summarize(
            [{**r, "status": ("synced" if r["status"] == "ready" else r["status"])} for r in all_results]
        )
        write_report(report_path, mode="preview (dry-run)", excel_path=excel_path, summary=summary, results=all_results)
        logger.info("Dry-run preview summary: %s", summary)
        logger.info("[dry-run] No records were written. Report: %s", report_path)
        return 3 if any(r["status"] in ISSUE_STATUSES for r in all_results) else 0

    if not assume_yes:
        answer = confirm_fn(
            f"Sync {len(records)} attendance record(s) to Firestore? Type YES to continue: "
        )
        if str(answer).strip() != "YES":
            write_report(report_path, mode="preview (cancelled by user)", excel_path=excel_path, summary=summarize(issue_results), results=issue_results)
            logger.info("Cancelled by user; nothing was written. Report: %s", report_path)
            return 0

    sync_results: list[dict] = []
    for start in range(0, len(records), chunk_size):
        chunk = records[start : start + chunk_size]
        outcome = client.send(chunk)
        by_row_id = {
            entry.get("rowId"): entry
            for entry in outcome.get("results") or []
            if isinstance(entry, dict)
        }
        for record in chunk:
            meta = record_meta[record["rowId"]]
            entry = by_row_id.get(record["rowId"]) or {}
            raw_status = entry.get("status") or "failed"
            sync_results.append(
                {
                    **_base_result(meta),
                    # Backend per-row transient failures arrive as "error";
                    # report them under the summary category "failed".
                    "status": "failed" if raw_status == "error" else raw_status,
                    "reason": entry.get("reason") or "",
                    "uid": entry.get("studentUid") or "",
                }
            )

    final_results = issue_results + sync_results
    summary = summarize(final_results)
    write_report(report_path, mode="sync", excel_path=excel_path, summary=summary, results=final_results)
    logger.info("Sync summary: %s", summary)
    for result in final_results:
        if result["status"] in ISSUE_STATUSES:
            logger.warning(
                "Row %s (%s %s): %s — %s",
                result["rowNumber"], result["rollNumber"], result["name"], result["status"], result.get("reason") or "",
            )
    logger.info("Report written to %s", report_path)
    # Backend "duplicate" on sync is the idempotent success path (reruns);
    # only other issues (conflicts, rejected, failed) fail the exit code.
    return 3 if any(r["status"] in (ISSUE_STATUSES - {"duplicate"}) for r in final_results) else 0


def _base_result(entry: dict) -> dict:
    return {
        "rowNumber": entry.get("rowNumber"),
        "rollNumber": entry.get("_roll", ""),
        "name": entry.get("studentName", ""),
        "uid": "",
        "reason": "",
    }


def _newest_daily_export() -> Path | None:
    folder = BASE_DIR / "daily_attendance_exports"
    files = sorted(folder.glob("DailyAttendance_*.xlsx")) if folder.exists() else []
    return files[-1] if files else None


def _load_roster_map(backend_url: str, logger) -> dict | None:
    """Optional Trade/Batch cross-check needs a signed-in user (principal
    gets the full roster). Returns None (with a warning) when unconfigured."""
    import os as _os

    if not (_os.environ.get("ITI_USER_TOKEN") or (_os.environ.get("ITI_USER_EMAIL") and _os.environ.get("ITI_USER_PASSWORD"))):
        return None
    try:
        token = obtain_id_token(backend_url)

        def call(name: str, data: dict) -> dict:
            return call_backend(backend_url, token, name, data)

        students = fetch_all_students(call)
        return {str(s.get("rollNumber") or "").upper(): s for s in students if s.get("rollNumber")}
    except Exception as exc:  # never block identity-checked sync on roster fetch
        logger.warning("Roster cross-check unavailable (%s); continuing without it.", exc)
        return None


def main(argv: list[str] | None = None, confirm_fn=None) -> int:
    load_dotenv(BASE_DIR / ".env")
    parser = argparse.ArgumentParser(description="Import a Daily Attendance workbook to Firestore via the backend.")
    parser.add_argument("--excel", default=None, help="DailyAttendance workbook path (default: newest in daily_attendance_exports/).")
    parser.add_argument("--dry-run", action="store_true", help="Validate + identity preview only; never writes.")
    parser.add_argument("--yes", action="store_true", help="Skip the confirmation prompt and sync immediately.")
    parser.add_argument("--backend-url", default=os.environ.get("ITI_BACKEND_URL", "http://127.0.0.1:8081"))
    parser.add_argument("--device-id", default=os.environ.get("ITI_SYNC_DEVICE_ID"))
    parser.add_argument("--key", default=os.environ.get("ITI_SYNC_KEY"))
    parser.add_argument("--chunk-size", type=int, default=200)
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument("--report", default=None, help="Sync report .xlsx path.")
    parser.add_argument("--skip-roster-check", action="store_true", help="Do not fetch the roster for Trade/Batch cross-check.")
    parser.add_argument("--log-file", default=str(BASE_DIR / "logs" / "daily_attendance_sync.log"))
    args = parser.parse_args(argv)

    logger = setup_logger(Path(args.log_file).expanduser(), verbose=False)

    excel_path = Path(args.excel).expanduser() if args.excel else _newest_daily_export()
    if excel_path is None:
        logger.error("No Excel file given and no DailyAttendance_*.xlsx found in daily_attendance_exports/. Run generate_daily_attendance.py first or pass --excel PATH.")
        return 1
    if not args.device_id or not str(args.device_id).strip():
        logger.error("No sync device id. Set ITI_SYNC_DEVICE_ID or pass --device-id.")
        return 1
    if not args.key or not str(args.key).strip():
        logger.error("No sync key. Set ITI_SYNC_KEY or pass --key.")
        return 1
    if args.chunk_size < 1 or args.chunk_size > 500:
        logger.error("--chunk-size must be between 1 and 500 (backend limit).")
        return 1

    config = BackendConfig(base_url=args.backend_url, device_id=args.device_id, key=args.key, timeout=args.timeout)
    client = SyncClient(config, logger)
    roster_map = None if args.skip_roster_check else _load_roster_map(args.backend_url, logger)

    try:
        return execute(
            excel_path,
            dry_run=args.dry_run,
            assume_yes=args.yes,
            chunk_size=args.chunk_size,
            client=client,
            confirm_fn=confirm_fn or input,
            logger=logger,
            report_path=Path(args.report).expanduser() if args.report else None,
            roster_map=roster_map,
        )
    except WorkbookStructureError as exc:
        logger.error("%s", exc)
        return 1
    except BackendError as exc:
        logger.error("%s", exc)
        return 4 if exc.fatal else 2


if __name__ == "__main__":
    raise SystemExit(main())
