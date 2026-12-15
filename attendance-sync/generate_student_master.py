#!/usr/bin/env python3
"""Exports the current student roster from the backend into a Student
Master Excel workbook (read-only).

Authentication: the existing student-list API (`listStudents`) requires a
Firebase Auth Bearer token (PRINCIPAL for the full roster; TEACHER gets only
their scoped students, STUDENT only themselves). This utility therefore
signs in with operator-supplied credentials from the environment:

  * ITI_USER_TOKEN            – a ready ID token (short-lived), or
  * ITI_USER_EMAIL + ITI_USER_PASSWORD – signed in via the Auth REST API

Credentials/tokens are read from the environment only and are never printed
or written to the workbook. If neither is configured the program stops with
a clear error instead of guessing or accessing Firestore directly.

Output: attendance-sync/student_master_exports/StudentMaster_<timestamp>.xlsx
Sheets: StudentMaster (one row per student), README, Reference_Trades_Batches.
The Reference sheet is filled from the Trades/Batches APIs when available
and otherwise derived from the roster itself (codes/ids only).

Usage:
    python generate_student_master.py [--output-dir PATH] [--page-size N]
                                      [--no-phone-lookup]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sync_attendance import BASE_DIR, load_dotenv  # noqa: E402

DEFAULT_BACKEND_URL = "http://127.0.0.1:8081"
DEFAULT_PAGE_SIZE = 500
HEADERS = [
    "Roll Number",
    "Student Name",
    "Trade",
    "Batch",
    "Status",
    "Device User ID",
    "Phone",
    "Student UID",
]


class ExportError(Exception):
    """Configuration or backend-export failure (message contains no secrets)."""


# ---------------------------------------------------------------------------
# Backend client (Bearer callables, same {data} -> {result} envelope)
# ---------------------------------------------------------------------------


def _post_json(url: str, payload: dict, headers: dict | None = None) -> dict:
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json", **(headers or {})},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        raise ExportError(f"HTTP {exc.code} from {url}: {detail}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise ExportError(f"Could not reach {url}: {exc}") from exc


def call_backend(backend_url: str, token: str, name: str, data: dict) -> dict:
    payload = _post_json(
        backend_url.rstrip("/") + f"/call/{name}",
        {"data": data},
        headers={"Authorization": f"Bearer {token}"},
    )
    if isinstance(payload, dict) and "error" in payload:
        err = payload.get("error") or {}
        raise ExportError(f"{name} failed: {err.get('message') or 'backend error'}")
    result = payload.get("result") if isinstance(payload, dict) else None
    if not isinstance(result, dict):
        raise ExportError(f"{name} response did not contain a result object.")
    return result


def obtain_id_token(backend_url: str, env: dict | None = None) -> str:
    """Returns a Firebase ID token without logging any credential material."""
    env = os.environ if env is None else env
    token = (env.get("ITI_USER_TOKEN") or "").strip()
    if token:
        return token

    email = (env.get("ITI_USER_EMAIL") or "").strip()
    password = env.get("ITI_USER_PASSWORD") or ""
    if not email or not password:
        raise ExportError(
            "No export credentials configured. Set ITI_USER_TOKEN, or "
            "ITI_USER_EMAIL + ITI_USER_PASSWORD (a PRINCIPAL account is "
            "required for the complete roster; the device-key sync API "
            "cannot list students)."
        )

    is_local = "127.0.0.1" in backend_url or "localhost" in backend_url
    auth_base = (env.get("ITI_FIREBASE_AUTH_URL") or "").strip().rstrip("/")
    if not auth_base:
        auth_base = (
            "http://127.0.0.1:9099" if is_local else "https://identitytoolkit.googleapis.com"
        )
    api_key = (env.get("ITI_FIREBASE_API_KEY") or "").strip() or (
        "demo-api-key" if is_local else ""
    )
    if not api_key:
        raise ExportError(
            "ITI_FIREBASE_API_KEY is required to sign in against a non-local backend."
        )
    # The Auth emulator serves the googleapis path under its own host;
    # the real API base already ends at that host.
    sign_in_path = (
        "/v1/accounts:signInWithPassword"
        if "identitytoolkit.googleapis.com" in auth_base
        else "/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword"
    )
    payload = _post_json(
        f"{auth_base}{sign_in_path}?key={api_key}",
        {"email": email, "password": password, "returnSecureToken": True},
    )
    id_token = payload.get("idToken") if isinstance(payload, dict) else None
    if not id_token:
        raise ExportError("Sign-in did not return an ID token.")
    return id_token


# ---------------------------------------------------------------------------
# Fetching (paged roster + optional reference data)
# ---------------------------------------------------------------------------


def fetch_all_students(call, page_size: int = DEFAULT_PAGE_SIZE) -> list[dict]:
    """Fetches EVERY roster page via listStudents (never just the first 50)."""
    students: list[dict] = []
    page = 1
    while True:
        data = call("listStudents", {"page": page, "pageSize": page_size})
        rows = data.get("students") or []
        students.extend(rows)
        has_more = data.get("hasMore")
        if has_more is None:
            has_more = len(rows) == page_size
        if not has_more or not rows:
            break
        page += 1
    return students


def enrich_phone(call, student: dict) -> str:
    """Phone lives only on the full getStudent record (listStudents omits it)."""
    uid = student.get("uid") or ""
    if not uid:
        return ""
    try:
        full = call("getStudent", {"studentUid": uid})
    except ExportError:
        return ""
    phone = full.get("phone") or ""
    return str(phone).strip() if isinstance(phone, str) else ""


def fetch_reference(call, students: list[dict]):
    """Trades/batches from the backend when available, else roster-derived."""
    trades = None
    batches = None
    try:
        trades = (call("listTrades", {}) or {}).get("trades")
    except ExportError:
        trades = None
    try:
        batches = (call("listBatches", {}) or {}).get("batches")
    except ExportError:
        batches = None
    if trades and batches:
        return trades, batches, "backend API (listTrades/listBatches)"
    trade_codes = sorted({s.get("tradeId") for s in students if s.get("tradeId")})
    batch_rows = []
    seen_batches = set()
    for s in students:
        bid = s.get("batchId")
        if bid and bid not in seen_batches:
            seen_batches.add(bid)
            batch_rows.append({"id": bid, "name": "", "tradeId": s.get("tradeId") or ""})
    return (
        [{"code": code, "name": ""} for code in trade_codes],
        batch_rows,
        "derived from the exported roster (backend list APIs unavailable)",
    )


# ---------------------------------------------------------------------------
# Workbook writing
# ---------------------------------------------------------------------------


def _style_header_row(sheet, row: int = 1) -> None:
    for cell in sheet[row]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2563EB")


def build_workbook(students: list[dict], trades: list[dict], batches: list[dict], output: Path) -> Path:
    workbook = Workbook()

    sheet = workbook.active
    sheet.title = "StudentMaster"
    sheet.append(HEADERS)
    _style_header_row(sheet)
    for student in students:
        sheet.append(
            [
                student.get("rollNumber") or "",
                student.get("name") or "",
                student.get("tradeId") or "",
                student.get("batchId") or "",
                student.get("status") or "",
                student.get("deviceUserId") or "",
                student.get("phone") or "",
                student.get("uid") or "",
            ]
        )
    # Text format for identifier columns preserves leading zeros.
    for row in sheet.iter_rows(min_row=2, max_col=len(HEADERS)):
        for column in (1, 6, 7, 8):  # Roll Number, Device User ID, Phone, Student UID
            row[column - 1].number_format = "@"
    for index, width in enumerate([16, 26, 14, 14, 12, 18, 16, 26], start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions

    readme = workbook.create_sheet("README")
    readme.column_dimensions["A"].width = 115
    lines = [
        "Student Master Workbook — ITI Attendance Management System",
        "",
        "Purpose: this workbook is the editable master list of students. A later sync step",
        "validates these rows against Firestore (the source of truth) using Roll Number as",
        "the matching key. Daily attendance is maintained separately — one record per",
        "student per day — and is NOT part of this workbook.",
        "",
        "Columns:",
        "- Roll Number (required): the unique matching key. Keep as text; leading zeros matter.",
        "- Student Name (required): display name. Never used alone to identify a student.",
        "- Trade (required): trade code (see Reference_Trades_Batches).",
        "- Batch (required): batch ID belonging to the trade (see Reference_Trades_Batches).",
        "- Status (optional): ACTIVE, INACTIVE or SUSPENDED. Blank means ACTIVE for new students.",
        "- Device User ID (optional): eTimeTrackLite/machine user id used for attendance mapping.",
        "- Phone (optional): contact number, kept as text.",
        "- Student UID (reference/guard): system identifier filled in by the export.",
        "  Do not change it — if it does not match the Roll Number's student, the row is rejected.",
        "",
        "Rules:",
        "- Do not delete a row to deactivate a student. Use Status = INACTIVE instead;",
        "  historical attendance is always preserved.",
        "- Do not change Student UID values, and do not add passwords or tokens.",
        "- Students missing from this file are left untouched by synchronization.",
        "- Attendance punches are maintained separately (daily attendance system), not here.",
    ]
    for line in lines:
        readme.append([line])
    for row in readme.iter_rows(min_col=1, max_col=1):
        row[0].alignment = Alignment(wrap_text=True, vertical="top")

    ref = workbook.create_sheet("Reference_Trades_Batches")
    ref.append(["Trade Code", "Trade Name", "", "Batch ID", "Batch Name", "Trade ID"])
    _style_header_row(ref)
    trade_rows = [
        [t.get("code") or t.get("id") or "", t.get("name") or t.get("fullName") or ""]
        for t in (trades or [])
    ]
    batch_rows = [
        [b.get("id") or "", b.get("name") or "", b.get("tradeId") or ""]
        for b in (batches or [])
    ]
    for i in range(max(len(trade_rows), len(batch_rows))):
        left = trade_rows[i] if i < len(trade_rows) else ["", ""]
        right = batch_rows[i] if i < len(batch_rows) else ["", "", ""]
        ref.append([left[0], left[1], "", right[0], right[1], right[2]])
    for index, width in enumerate([16, 30, 4, 16, 30, 14], start=1):
        ref.column_dimensions[get_column_letter(index)].width = width
    ref.freeze_panes = "A2"

    output.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(output)
    return output


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    load_dotenv(BASE_DIR / ".env")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--backend-url",
        default=os.environ.get("ITI_BACKEND_URL", DEFAULT_BACKEND_URL),
        help="Backend base URL.",
    )
    parser.add_argument(
        "--output-dir",
        default=str(BASE_DIR / "student_master_exports"),
        help="Folder for the timestamped generated workbook.",
    )
    parser.add_argument("--page-size", type=int, default=DEFAULT_PAGE_SIZE)
    parser.add_argument(
        "--no-phone-lookup",
        action="store_true",
        help="Skip per-student getStudent calls (Phone column left blank).",
    )
    args = parser.parse_args(argv)

    try:
        token = obtain_id_token(args.backend_url)

        def call(name: str, data: dict) -> dict:
            return call_backend(args.backend_url, token, name, data)

        students = fetch_all_students(call, page_size=max(1, args.page_size))
        if not args.no_phone_lookup:
            for student in students:
                student["phone"] = enrich_phone(call, student)
        trades, batches, reference_source = fetch_reference(call, students)
    except ExportError as exc:
        print(f"Export failed: {exc}", file=sys.stderr)
        return 1

    timestamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    output = Path(args.output_dir).expanduser() / f"StudentMaster_{timestamp}.xlsx"
    build_workbook(students, trades, batches, output)
    print(f"Exported {len(students)} student(s).")
    print(f"Reference data source: {reference_source}.")
    print(f"Output: {output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
