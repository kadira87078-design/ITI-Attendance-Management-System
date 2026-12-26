#!/usr/bin/env python3
"""Student Master Excel -> Firestore synchronization CLI.

Reads a StudentMaster workbook produced by generate_student_master.py,
validates it, runs the read-only preview endpoint, and only after explicit
confirmation calls the sync endpoint. Attendance records are never read or
written by this program.

Workflow:
    python student_master_sync.py --excel <workbook.xlsx> --dry-run
    python student_master_sync.py --excel <workbook.xlsx>          # asks YES
    python student_master_sync.py --excel <workbook.xlsx> --yes    # non-interactive

Exit codes: 0 = clean/cancelled, 1 = workbook/config error,
2 = transient backend failure (safe to rerun), 3 = row issues present,
4 = authentication/configuration rejected by the backend.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sync_attendance import (  # noqa: E402
    BASE_DIR,
    BackendConfig,
    INVALID_CREDENTIALS_HINT,
    cell_to_str,
    load_dotenv,
    setup_logger,
)

SHEET_NAME = "StudentMaster"
REQUIRED_COLUMNS = ["Roll Number", "Student Name", "Trade"]
OPTIONAL_COLUMNS = ["Status", "Device User ID", "Phone", "Student UID", "Email"]
COLUMN_TO_FIELD = {
    "Roll Number": "rollNumber",
    "Student Name": "name",
    "Trade": "tradeId",
    "Status": "status",
    "Device User ID": "deviceUserId",
    "Phone": "phone",
    "Student UID": "studentUid",
    "Email": "email",
}
VALID_STATUSES = {"ACTIVE", "INACTIVE", "SUSPENDED"}
ISSUE_STATUSES = {"duplicate", "invalid", "ambiguous", "failed"}
PREVIEW_ENDPOINT = "/call/previewStudentMasterSync"
SYNC_ENDPOINT = "/call/syncStudentMaster"


class WorkbookStructureError(Exception):
    """The workbook cannot be used at all (missing sheet/columns, unreadable)."""


class MasterSyncTransportError(Exception):
    """Backend call failed before/independent of row results."""

    def __init__(self, message: str, *, fatal: bool):
        super().__init__(message)
        self.fatal = fatal


# ---------------------------------------------------------------------------
# Workbook reading + client-side validation
# ---------------------------------------------------------------------------


def read_master_workbook(path: Path) -> tuple[list[dict], list[str]]:
    """Reads StudentMaster rows. Returns (rows, warnings).

    Each row is {rowNumber, rollNumber, name, tradeId, status,
    deviceUserId, phone, studentUid} with text preserved. Blank rows are
    skipped. Structural problems raise WorkbookStructureError.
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
        for optional_sheet in ("README", "Reference_Trades_Batches"):
            if optional_sheet not in workbook.sheetnames:
                warnings.append(f"Worksheet {optional_sheet!r} is missing (expected from the generator).")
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
                continue
            if name in column_index:
                raise WorkbookStructureError(f"Duplicate column {name!r} in the header row.")
            column_index[name] = index

        missing = [name for name in REQUIRED_COLUMNS if name not in column_index]
        if missing:
            raise WorkbookStructureError(
                f"{path.name} is missing required column(s): {', '.join(missing)}."
            )

        rows: list[dict] = []
        for row_number, values in enumerate(rows_iter, start=2):
            values = values or ()
            cells = {}
            for column, field in COLUMN_TO_FIELD.items():
                idx = column_index.get(column)
                raw = values[idx] if idx is not None and idx < len(values) else None
                cells[field] = cell_to_str(raw).strip()
            if all(value == "" for value in cells.values()):
                continue
            rows.append({"rowNumber": row_number, **cells})
        return rows, warnings
    finally:
        workbook.close()


def validate_master_rows(rows: list[dict]) -> tuple[list[dict], list[dict]]:
    """Client-side per-row validation mirroring backend rules.

    Returns (payloads, invalid_results). Payloads keep `_rowNumber`/`_name`
    metadata (stripped before sending). Duplicate roll/UID rows are reported
    as `duplicate` and only the first occurrence is sent.
    """
    payloads: list[dict] = []
    results: list[dict] = []
    seen_rolls: dict[str, int] = {}
    seen_uids: dict[str, int] = {}

    for row in rows:
        row_number = row["rowNumber"]
        roll = (row.get("rollNumber") or "").upper()
        uid = row.get("studentUid") or ""
        reasons: list[str] = []
        if not roll:
            reasons.append("Roll number is required.")
        if not row.get("name"):
            reasons.append("Student name is required.")
        if not row.get("tradeId"):
            reasons.append("Trade is required.")
        phone = (row.get("phone") or "").strip()
        if phone and not (len(phone) == 10 and phone.isdigit()):
            reasons.append("Incorrect mobile number. Enter a valid 10-digit mobile number.")
        status = (row.get("status") or "").upper()
        if status and status not in VALID_STATUSES:
            reasons.append(f"Invalid status {status!r} (allowed: ACTIVE, INACTIVE, SUSPENDED).")

        result_status = "invalid"
        if not reasons and roll in seen_rolls:
            reasons.append(f"Duplicate roll number within file (first seen on row {seen_rolls[roll]}).")
            result_status = "duplicate"
        elif not reasons and uid and uid in seen_uids:
            reasons.append(f"Duplicate student UID within file (first seen on row {seen_uids[uid]}).")
            result_status = "duplicate"

        if reasons:
            results.append(
                {
                    "rowNumber": row_number,
                    "rollNumber": roll,
                    "name": row.get("name") or "",
                    "status": result_status,
                    "reason": " ".join(reasons),
                    "uid": uid,
                }
            )
            continue

        seen_rolls[roll] = row_number
        if uid:
            seen_uids[uid] = row_number

        payload: dict = {
            "_rowNumber": row_number,
            "_name": row.get("name") or "",
            "rollNumber": roll,
            "name": row.get("name") or "",
            "tradeId": row.get("tradeId") or "",
        }
        if status:
            payload["status"] = status
        if row.get("deviceUserId"):
            payload["deviceUserId"] = row["deviceUserId"]
        if row.get("phone"):
            payload["phone"] = row["phone"]
        # Phase 7 Correction: email is entered manually in the sheet and
        # forwarded as-is; the backend never generates one. Rows creating
        # new students must carry it (backend reports per-row invalid).
        if row.get("email"):
            payload["email"] = row["email"]
        if uid:
            payload["studentUid"] = uid
        payloads.append(payload)
    return payloads, results


# ---------------------------------------------------------------------------
# Backend client (device authentication, existing pattern)
# ---------------------------------------------------------------------------


def make_caller(config: BackendConfig):
    """Returns call(endpoint, rows_chunk) -> result dict. Single attempt:

    transport failures are never blindly retried (a lost response could mean
    the server already applied rows; rerunning is safe and idempotent
    because the backend matches by roll number).
    """

    base_url = config.base_url.rstrip("/")

    def call(endpoint: str, rows_chunk: list[dict]) -> dict:
        body = json.dumps({"data": {"rows": rows_chunk}}).encode("utf-8")
        request = urllib.request.Request(
            base_url + endpoint,
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "X-Sync-Device-Id": config.device_id,
                "X-Sync-Key": config.key,
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=config.timeout) as response:
                raw = response.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:500]
            try:
                exc.close()
            except Exception:
                pass
            message = f"HTTP {exc.code} from backend: {detail}"
            if exc.code == 401 and "Invalid sync device credentials" in detail:
                message += INVALID_CREDENTIALS_HINT
            raise MasterSyncTransportError(message, fatal=exc.code in (400, 401, 403, 404)) from exc
        except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException) as exc:
            raise MasterSyncTransportError(
                f"Could not reach backend at {base_url}: {exc}", fatal=False
            ) from exc

        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise MasterSyncTransportError("Backend returned non-JSON content.", fatal=True) from exc
        if isinstance(payload, dict) and "error" in payload:
            err = payload.get("error") or {}
            message = str(err.get("message") or "Backend rejected the request.")
            if message == "Invalid sync device credentials.":
                message += INVALID_CREDENTIALS_HINT
            raise MasterSyncTransportError(message, fatal=True)
        result = payload.get("result") if isinstance(payload, dict) else None
        if not isinstance(result, dict):
            raise MasterSyncTransportError("Backend response did not contain a result object.", fatal=True)
        return result

    return call


def _strip_metadata(payload: dict) -> dict:
    return {k: v for k, v in payload.items() if not k.startswith("_")}


def _chunked(payloads: list[dict], size: int):
    for start in range(0, len(payloads), size):
        yield payloads[start : start + size]


def _merge_results(payloads: list[dict], backend_results: list[dict]) -> list[dict]:
    merged = []
    by_index = {entry.get("index"): entry for entry in backend_results if isinstance(entry, dict)}
    for offset, payload in enumerate(payloads):
        entry = by_index.get(offset) or {}
        merged.append(
            {
                "rowNumber": payload.get("_rowNumber"),
                "rollNumber": entry.get("rollNumber") or payload.get("rollNumber", ""),
                "name": payload.get("_name", ""),
                "status": entry.get("status") or "failed",
                "reason": entry.get("reason") or "",
                "uid": entry.get("uid") or payload.get("studentUid") or "",
                "changedFields": entry.get("changedFields") or [],
            }
        )
    return merged


def summarize(results: list[dict]) -> dict[str, int]:
    summary = {"created": 0, "updated": 0, "unchanged": 0, "duplicate": 0, "invalid": 0, "ambiguous": 0, "failed": 0}
    for result in results:
        status = result.get("status") or "failed"
        summary[status if status in summary else "failed"] += 1
    return summary


def write_report(path: Path, *, mode: str, excel_path: Path, summary: dict, results: list[dict]) -> Path:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Summary"
    sheet.append(["Student Master Sync Report"])
    sheet.append(["Mode", mode])
    sheet.append(["Excel", str(excel_path)])
    sheet.append(["Generated At", datetime.now().astimezone().isoformat(timespec="seconds")])
    sheet.append([])
    sheet.append(["Metric", "Count"])
    for key in ("created", "updated", "unchanged", "duplicate", "invalid", "ambiguous", "failed"):
        sheet.append([key, summary.get(key, 0)])
    sheet.append(["total", sum(summary.values())])
    for cell in sheet[6]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2563EB")
    sheet.column_dimensions["A"].width = 22
    sheet.column_dimensions["B"].width = 60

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
    for index, width in enumerate([8, 16, 26, 14, 60, 28], start=1):
        detail.column_dimensions[get_column_letter(index)].width = width

    path.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(path)
    return path


def default_report_path(excel_path: Path) -> Path:
    stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    return BASE_DIR / "student_master_reports" / f"StudentMasterSyncReport_{stamp}.xlsx"


def execute(
    excel_path: Path,
    *,
    dry_run: bool,
    assume_yes: bool,
    chunk_size: int,
    call_fn,
    confirm_fn,
    logger,
    report_path: Path | None = None,
) -> int:
    rows, warnings = read_master_workbook(excel_path)
    for warning in warnings:
        logger.warning("%s", warning)
    payloads, local_results = validate_master_rows(rows)
    logger.info(
        "Read %s data row(s) from %s; %s valid row(s), %s invalid/duplicate row(s).",
        len(rows),
        excel_path.name,
        len(payloads),
        len(local_results),
    )

    # Preview first (read-only on the backend), in backend-sized chunks.
    preview_results: list[dict] = []
    for chunk in _chunked(payloads, chunk_size):
        result = call_fn(PREVIEW_ENDPOINT, [_strip_metadata(p) for p in chunk])
        preview_results.extend(_merge_results(chunk, result.get("results") or []))

    all_preview = local_results + preview_results
    preview_summary = summarize(all_preview)
    logger.info("Preview summary: %s", preview_summary)
    for result in all_preview:
        if result["status"] in ISSUE_STATUSES:
            logger.warning(
                "Row %s (%s %s): %s — %s",
                result["rowNumber"],
                result["rollNumber"],
                result["name"],
                result["status"],
                result.get("reason") or "",
            )

    report_path = report_path or default_report_path(excel_path)

    if dry_run:
        write_report(report_path, mode="preview (dry-run)", excel_path=excel_path, summary=preview_summary, results=all_preview)
        logger.info("[dry-run] No records were written. Report: %s", report_path)
        return 3 if any(r["status"] in ISSUE_STATUSES for r in all_preview) else 0

    if not assume_yes:
        answer = confirm_fn(
            f"Sync {len(payloads)} valid student row(s) to Firestore? Type YES to continue: "
        )
        if str(answer).strip() != "YES":
            write_report(report_path, mode="preview (cancelled by user)", excel_path=excel_path, summary=preview_summary, results=all_preview)
            logger.info("Cancelled by user; nothing was written. Preview report: %s", report_path)
            return 0

    sync_results: list[dict] = []
    for chunk in _chunked(payloads, chunk_size):
        result = call_fn(SYNC_ENDPOINT, [_strip_metadata(p) for p in chunk])
        sync_results.extend(_merge_results(chunk, result.get("results") or []))

    final_results = local_results + sync_results
    final_summary = summarize(final_results)
    write_report(report_path, mode="sync", excel_path=excel_path, summary=final_summary, results=final_results)
    logger.info("Sync summary: %s", final_summary)
    for result in final_results:
        if result["status"] in ISSUE_STATUSES:
            logger.warning(
                "Row %s (%s %s): %s — %s",
                result["rowNumber"],
                result["rollNumber"],
                result["name"],
                result["status"],
                result.get("reason") or "",
            )
    logger.info("Report written to %s", report_path)
    return 3 if any(r["status"] in ISSUE_STATUSES for r in final_results) else 0


def _newest_export() -> Path | None:
    folder = BASE_DIR / "student_master_exports"
    files = sorted(folder.glob("StudentMaster_*.xlsx")) if folder.exists() else []
    return files[-1] if files else None


def main(argv: list[str] | None = None, confirm_fn=None) -> int:
    load_dotenv(BASE_DIR / ".env")
    parser = argparse.ArgumentParser(description="Sync the Student Master workbook to Firestore via the backend.")
    parser.add_argument("--excel", default=None, help="Student Master workbook path (default: newest file in student_master_exports/).")
    parser.add_argument("--dry-run", action="store_true", help="Preview only; never writes to Firestore.")
    parser.add_argument("--yes", action="store_true", help="Skip the confirmation prompt and sync immediately.")
    parser.add_argument("--backend-url", default=os.environ.get("ITI_BACKEND_URL", "http://127.0.0.1:8081"))
    parser.add_argument("--device-id", default=os.environ.get("ITI_SYNC_DEVICE_ID"))
    parser.add_argument("--key", default=os.environ.get("ITI_SYNC_KEY"))
    parser.add_argument("--chunk-size", type=int, default=200)
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument("--report", default=None, help="Error/sync report .xlsx path.")
    parser.add_argument("--log-file", default=str(BASE_DIR / "logs" / "student_master_sync.log"))
    args = parser.parse_args(argv)

    logger = setup_logger(Path(args.log_file).expanduser(), verbose=False)

    excel_path = Path(args.excel).expanduser() if args.excel else _newest_export()
    if excel_path is None:
        logger.error(
            "No Excel file given and no StudentMaster_*.xlsx found in student_master_exports/. "
            "Run generate_student_master.py first or pass --excel PATH."
        )
        return 1
    if not args.device_id or not str(args.device_id).strip():
        logger.error("No sync device id. Set ITI_SYNC_DEVICE_ID or pass --device-id.")
        return 1
    if not args.key or not str(args.key).strip():
        logger.error("No sync key. Set ITI_SYNC_KEY or pass --key.")
        return 1
    if args.chunk_size < 1 or args.chunk_size > 200:
        logger.error("--chunk-size must be between 1 and 200 (backend limit).")
        return 1

    config = BackendConfig(
        base_url=args.backend_url,
        device_id=args.device_id,
        key=args.key,
        timeout=args.timeout,
    )
    try:
        return execute(
            excel_path,
            dry_run=args.dry_run,
            assume_yes=args.yes,
            chunk_size=args.chunk_size,
            call_fn=make_caller(config),
            confirm_fn=confirm_fn or input,
            logger=logger,
            report_path=Path(args.report).expanduser() if args.report else None,
        )
    except WorkbookStructureError as exc:
        logger.error("%s", exc)
        return 1
    except MasterSyncTransportError as exc:
        logger.error("%s", exc)
        return 4 if exc.fatal else 2


if __name__ == "__main__":
    raise SystemExit(main())
