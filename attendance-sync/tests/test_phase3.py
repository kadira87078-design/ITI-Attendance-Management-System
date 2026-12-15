"""Phase 3 tests: configurable export adapter, mapping report, directions.

All workbook layouts in this file are SYNTHETIC. No real eSSL export workbook
was available, so these tests prove the adapter handles the labelled synthetic
layouts only; they do not prove compatibility with a real machine export.

Run from the attendance-sync directory:
    python -m unittest discover -s tests -v
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import tempfile
import threading
import unittest
from argparse import Namespace
from datetime import date, datetime, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from openpyxl import Workbook

SYNC_DIR = Path(__file__).resolve().parents[1]
if str(SYNC_DIR) not in sys.path:
    sys.path.insert(0, str(SYNC_DIR))

import sync_attendance as sync  # noqa: E402

STUDENT_MAP = {
    "ESSL-1001": "stuA",
    "ESSL-1002": "stuB",
    "ITI2024003": "stuC",
    "INACTIVE-1": "stuInactive",
    "AMBIG-1": "stuAmbig",
}
# Backend-style resolution outcome per machine id (default: ok when mapped).
RESOLUTION = {
    "UNKNOWN-9": "unknown_student",
    "INACTIVE-1": "inactive_student",
    "AMBIG-1": "ambiguous_student",
}
EXCEL_EPOCH = datetime(1899, 12, 30)


def excel_serial(moment: datetime) -> float:
    return (moment - EXCEL_EPOCH).total_seconds() / 86400


def write_workbook(path: Path, rows, headers=None) -> None:
    workbook = Workbook()
    sheet = workbook.active
    if headers is not None:
        sheet.append(headers)
    for row in rows:
        sheet.append(row)
    workbook.save(path)


def write_raw_rows(path: Path, rows) -> None:
    """Writes rows verbatim (title rows, blanks, repeated headers allowed)."""
    workbook = Workbook()
    sheet = workbook.active
    for row in rows:
        sheet.append(row)
    workbook.save(path)


class FakePhase3Backend(BaseHTTPRequestHandler):
    """In-process fake implementing sync + mapping-preview contracts.

    Mirrors the real backend rules used by these tests: deviceUserId/roll
    mapping outcomes supplied per-id, manual records preserved, Excel-sync
    records updated only on a punch superset (or a direction-only change).
    """

    server_version = "Phase3Stub/1.0"

    def _send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):  # noqa: N802 (http.server API)
        length = int(self.headers.get("Content-Length", "0"))
        payload = json.loads(self.rfile.read(length).decode("utf-8"))
        self.server.requests.append({"path": self.path, "payload": payload})

        if self.server.mode == "unauthorized":
            self._send_json(
                401, {"error": {"status": "UNAUTHENTICATED", "message": "no"}}
            )
            return
        if self.server.mode == "fail":
            self._send_json(
                503, {"error": {"status": "UNAVAILABLE", "message": "down"}}
            )
            return

        data = payload.get("data", {})

        if self.path.endswith("/previewSyncMapping"):
            results = []
            for machine_id in data.get("machineUserIds", []):
                if not sync.MACHINE_USER_ID_RE.match(str(machine_id)):
                    results.append(
                        {
                            "machineUserId": machine_id,
                            "status": "invalid",
                            "reason": "unsupported characters",
                        }
                    )
                elif machine_id in self.server.preview_map:
                    results.append(dict(self.server.preview_map[machine_id]))
                else:
                    results.append(
                        {"machineUserId": machine_id, "status": "unknown_student"}
                    )
            self._send_json(
                200,
                {
                    "result": {
                        "success": True,
                        "total": len(results),
                        "results": results,
                    }
                },
            )
            return

        records = data.get("records", [])
        results = []
        for index, record in enumerate(records):
            row_id = record.get("rowId")
            machine_id = record.get("machineUserId")
            outcome = self.server.resolution.get(
                machine_id,
                "ok" if machine_id in self.server.student_map else "unknown_student",
            )
            uid = self.server.student_map.get(machine_id)
            if outcome != "ok":
                entry = {"index": index, "rowId": row_id, "status": outcome}
                if uid:
                    entry["studentUid"] = uid
                results.append(entry)
                continue

            doc_id = f"{uid}_{record['date']}_{record.get('subjectId') or 'GENERAL'}"
            punches = sorted(set(record.get("punches") or []))
            directions = record.get("punchDirections") or {}
            existing = self.server.records.get(doc_id)

            if existing is None:
                stored = {
                    "studentUid": uid,
                    "date": record["date"],
                    "subjectId": record.get("subjectId"),
                    "status": record["status"],
                    "checkInTime": record.get("inTime"),
                    "checkOutTime": record.get("outTime"),
                    "punches": punches,
                    "punchCount": len(punches),
                    "source": "MACHINE",
                    "ingestion": "EXCEL_SYNC",
                    "markedBy": "device:test",
                }
                if directions:
                    stored["punchDirections"] = dict(directions)
                self.server.records[doc_id] = stored
                status = "synced"
            elif existing.get("source") in (None, "", "MANUAL", "PRINCIPAL", "TEACHER"):
                status = "manual_conflict"
            elif (
                existing.get("source") == "MACHINE"
                and existing.get("ingestion") == "EXCEL_SYNC"
            ):
                current = set(existing.get("punches") or [])
                superset = len(punches) > len(current) and current <= set(punches)
                direction_change = punches == sorted(current) and directions and (
                    directions != (existing.get("punchDirections") or {})
                )
                if superset or direction_change:
                    existing.update(
                        {
                            "status": record["status"],
                            "checkInTime": record.get("inTime"),
                            "checkOutTime": record.get("outTime"),
                            "punches": punches,
                            "punchCount": len(punches),
                        }
                    )
                    if directions:
                        existing["punchDirections"] = dict(directions)
                    status = "updated"
                else:
                    status = "duplicate"
            else:
                status = "duplicate"

            results.append(
                {
                    "index": index,
                    "rowId": row_id,
                    "status": status,
                    "studentUid": uid,
                    "attendanceRecordId": doc_id,
                }
            )

        self._send_json(
            200,
            {
                "result": {
                    "success": True,
                    "batchId": "batch-phase3",
                    "deviceId": self.headers.get("X-Sync-Device-Id"),
                    "received": len(records),
                    "results": results,
                }
            },
        )

    def log_message(self, *args):  # silence the test server
        pass


class FakeBackend:
    def __init__(self, mode: str = "ok"):
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), FakePhase3Backend)
        self.httpd.mode = mode
        self.httpd.requests = []
        self.httpd.records = {}
        self.httpd.student_map = dict(STUDENT_MAP)
        self.httpd.resolution = dict(RESOLUTION)
        self.httpd.preview_map = {}
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    @property
    def url(self) -> str:
        host, port = self.httpd.server_address
        return f"http://{host}:{port}"

    @property
    def requests(self):
        return self.httpd.requests

    @property
    def records(self):
        return self.httpd.records

    @property
    def mode(self):
        return self.httpd.mode

    @mode.setter
    def mode(self, value: str):
        self.httpd.mode = value

    def sent_records(self, request_index: int = 0):
        sync_requests = [
            r for r in self.requests if r["path"].endswith("/syncAttendance")
        ]
        return sync_requests[request_index]["payload"]["data"]["records"]

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)


class Phase3TestCase(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tempdir.name)
        self.excel = self.root / "attendance.xlsx"
        self.state = self.root / "sync_state.json"
        self.log = self.root / "sync.log"
        self.logger = sync.setup_logger(self.log, verbose=False)

    def tearDown(self):
        for handler in self.logger.handlers[:]:
            try:
                handler.close()
            finally:
                self.logger.removeHandler(handler)
        self.tempdir.cleanup()

    def make_args(self, backend_url: str, **overrides) -> Namespace:
        values = {
            "excel": str(self.excel),
            "backend_url": backend_url,
            "device_id": "sync-pc-test",
            "key": "test-key",
            "state_file": str(self.state),
            "log_file": str(self.log),
            "timeout": 5.0,
            "max_retries": 1,
            "retry_delay": 0.0,
            "watch": False,
            "interval": 1.0,
            "dry_run": False,
            "retry_skipped": False,
            "fail_on_rejected": False,
            "generate_device_key": False,
            "verbose": False,
            # Phase 3 fields (getattr-tolerant in the program, explicit here).
            "layout_file": None,
            "mapping_report": None,
        }
        values.update(overrides)
        return Namespace(**values)

    def aggregate_workbook(self, headers, rows, layout=None):
        write_workbook(self.excel, rows, headers=headers)
        loaded = sync.load_rows(self.excel, layout=layout, logger=self.logger)
        state = sync.SyncState(self.state)
        records, stats = sync.prepare_aggregated_records(loaded, state, self.logger)
        return records, stats, loaded


# ---------------------------------------------------------------------------
# Date / time parsing (Excel values and text)
# ---------------------------------------------------------------------------


class DateTimeParsingTests(Phase3TestCase):
    def test_text_date_formats(self):
        expected = "2026-12-01"
        for value in [
            "2026-12-01",
            "01-12-2026",
            "01/12/2026",
            "2026/12/01",
            "01.12.2026",
            "2026.12.01",
            "20261201",
            "01-Dec-2026",
            "01 Dec 2026",
            "Dec 01, 2026",
        ]:
            with self.subTest(value=value):
                self.assertEqual(sync.parse_date(value), expected)

    def test_excel_date_values(self):
        self.assertEqual(sync.parse_date(date(2026, 12, 1)), "2026-12-01")
        self.assertEqual(
            sync.parse_date(datetime(2026, 12, 1, 9, 30)), "2026-12-01"
        )
        serial = excel_serial(datetime(2026, 12, 1))
        self.assertEqual(sync.parse_date(serial), "2026-12-01")
        self.assertEqual(sync.parse_date(int(serial)), "2026-12-01")

    def test_text_and_excel_time_formats_preserve_seconds(self):
        cases = {
            "09:02": "09:02:00",
            "09:02:30": "09:02:30",
            "09.05": "09:05:00",
            "09.05.30": "09:05:30",
            "9:02 AM": "09:02:00",
            "4:45 PM": "16:45:00",
            "04:45:07PM": "16:45:07",
        }
        for value, expected in cases.items():
            with self.subTest(value=value):
                self.assertEqual(sync.parse_time(value), expected)
        self.assertEqual(sync.parse_time(time(9, 2, 30)), "09:02:30")
        self.assertEqual(
            sync.parse_time(datetime(2026, 12, 1, 16, 45, 7)), "16:45:07"
        )
        self.assertEqual(sync.parse_time(0.5), "12:00:00")
        self.assertEqual(sync.parse_time(9.5 / 24), "09:30:00")
        self.assertIsNone(sync.parse_time(""))
        self.assertIsNone(sync.parse_time(None))

    def test_datetime_cells(self):
        self.assertEqual(
            sync.parse_datetime("2026-12-01 09:02:30"), ("2026-12-01", "09:02:30")
        )
        self.assertEqual(
            sync.parse_datetime("01/12/2026 09:02"), ("2026-12-01", "09:02:00")
        )
        self.assertEqual(
            sync.parse_datetime(datetime(2026, 12, 1, 9, 2)),
            ("2026-12-01", "09:02:00"),
        )
        serial = excel_serial(datetime(2026, 12, 1, 9, 30))
        self.assertEqual(
            sync.parse_datetime(serial), ("2026-12-01", "09:30:00")
        )

    def test_invalid_dates_times_and_directions_are_rejected(self):
        for bad_date in ["31-02-2026", "2026-13-01", "not-a-date", ""]:
            with self.subTest(value=bad_date):
                with self.assertRaises(ValueError):
                    sync.parse_date(bad_date)
        for bad_time in ["25:00", "09:99", "9am", "noon"]:
            with self.subTest(value=bad_time):
                with self.assertRaises(ValueError):
                    sync.parse_time(bad_time)
        with self.assertRaises(ValueError):
            sync.parse_datetime("garbage")
        # Numeric direction codes are deliberately not guessed.
        for bad_direction in ["X", "1", "0", "both"]:
            with self.subTest(value=bad_direction):
                with self.assertRaises(ValueError):
                    sync.parse_direction(bad_direction)
        self.assertEqual(sync.parse_direction("in"), "IN")
        self.assertEqual(sync.parse_direction("Check Out"), "OUT")
        self.assertIsNone(sync.parse_direction(""))


# ---------------------------------------------------------------------------
# Synthetic layouts (labelled, not real-machine formats)
# ---------------------------------------------------------------------------


class SyntheticLayoutTests(Phase3TestCase):
    def test_alternate_daily_aliases_with_text_values(self):
        records, stats, _ = self.aggregate_workbook(
            ["Employee Code", "Name", "Punch Date", "Check In", "Check Out"],
            [["ESSL-1001", "Aarav", "01/12/2026", "09:02 AM", "4:45 PM"]],
        )
        self.assertEqual(stats["invalid"], 0)
        self.assertEqual(len(records), 1)
        record = records[0]
        self.assertEqual(record["date"], "2026-12-01")
        self.assertEqual(record["punches"], ["09:02:00", "16:45:00"])
        self.assertEqual(record["inTime"], "09:02:00")
        self.assertEqual(record["outTime"], "16:45:00")
        self.assertNotIn("punchDirections", record)

    def test_punch_time_and_direction_layout_preserves_seconds(self):
        records, stats, _ = self.aggregate_workbook(
            ["User ID", "Student", "Date", "Punch Time", "Direction"],
            [
                ["ESSL-1001", "Aarav", "2026-12-03", "09:01:30", "IN"],
                ["ESSL-1001", "Aarav", "2026-12-03", "12:30:00", "OUT"],
                ["ESSL-1001", "Aarav", "2026-12-03", "13:10:00", "IN"],
                ["ESSL-1001", "Aarav", "2026-12-03", "17:05:00", "OUT"],
            ],
        )
        self.assertEqual(stats["invalid"], 0)
        record = records[0]
        self.assertEqual(
            record["punches"],
            ["09:01:30", "12:30:00", "13:10:00", "17:05:00"],
        )
        self.assertEqual(
            record["punchDirections"],
            {
                "09:01:30": "IN",
                "12:30:00": "OUT",
                "13:10:00": "IN",
                "17:05:00": "OUT",
            },
        )
        self.assertEqual(record["inTime"], "09:01:30")
        self.assertEqual(record["outTime"], "17:05:00")
        # No shift policy exists, so no LATE/HALF_DAY is invented.
        self.assertEqual(record["status"], "PRESENT")

    def test_combined_datetime_layout(self):
        records, stats, _ = self.aggregate_workbook(
            ["Employee ID", "Name", "Punch Date Time", "Direction"],
            [
                ["ESSL-1002", "Diya", "2026-12-03 08:55:00", "IN"],
                ["ESSL-1002", "Diya", "03/12/2026 16:50", "OUT"],
            ],
        )
        self.assertEqual(stats["invalid"], 0)
        record = records[0]
        self.assertEqual(record["date"], "2026-12-03")
        self.assertEqual(record["punches"], ["08:55:00", "16:50:00"])
        self.assertEqual(record["punchDirections"]["08:55:00"], "IN")
        self.assertEqual(record["punchDirections"]["16:50:00"], "OUT")

    def test_excel_object_and_serial_values_in_workbook(self):
        date_serial = excel_serial(datetime(2026, 12, 1))
        records, stats, _ = self.aggregate_workbook(
            ["Machine User ID", "Student Name", "Attendance Date", "In Time", "Out Time"],
            [
                # Excel date/time objects.
                ["ESSL-1001", "Aarav", date(2026, 12, 1), time(9, 2, 30), time(16, 45)],
                # Numeric Excel serials (date serial + time fraction).
                ["ESSL-1002", "Diya", date_serial, 8.5 / 24, 16.75 / 24],
            ],
        )
        self.assertEqual(stats["invalid"], 0)
        by_id = {record["machineUserId"]: record for record in records}
        self.assertEqual(by_id["ESSL-1001"]["punches"], ["09:02:30", "16:45:00"])
        self.assertEqual(by_id["ESSL-1002"]["date"], "2026-12-01")
        self.assertEqual(by_id["ESSL-1002"]["punches"], ["08:30:00", "16:45:00"])

    def test_serial_datetime_workbook_cells(self):
        records, stats, _ = self.aggregate_workbook(
            ["Machine User ID", "Punch Date Time", "Direction"],
            [
                ["ESSL-1001", excel_serial(datetime(2026, 12, 1, 9, 30)), "IN"],
                ["ESSL-1001", datetime(2026, 12, 1, 17, 0), "OUT"],
            ],
        )
        self.assertEqual(stats["invalid"], 0)
        record = records[0]
        self.assertEqual(record["date"], "2026-12-01")
        self.assertEqual(record["punches"], ["09:30:00", "17:00:00"])

    def test_title_blank_and_repeated_header_rows_are_skipped(self):
        write_raw_rows(
            self.excel,
            [
                ["ITI Attendance Export -- SYNTHETIC SAMPLE"],
                [],
                ["Machine User ID", "Student Name", "Attendance Date", "In Time", "Out Time"],
                ["ESSL-1001", "Aarav", "2026-12-01", "09:02", "16:45"],
                [],
                ["Machine User ID", "Student Name", "Attendance Date", "In Time", "Out Time"],
                ["ESSL-1002", "Diya", "2026-12-01", "08:58", "16:50"],
            ],
        )
        rows = sync.load_rows(self.excel, logger=self.logger)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["_row_number"], 4)
        self.assertEqual(rows[1]["_row_number"], 7)
        records, stats = sync.prepare_aggregated_records(
            rows, sync.SyncState(self.state), self.logger
        )
        self.assertEqual(stats["invalid"], 0)
        self.assertEqual(len(records), 2)

    def test_subjects_merge_into_one_daily_record(self):
        # Phase 1 daily model: subjects are not part of attendance, so rows
        # for different subjects on the same day merge into one record.
        records, stats, _ = self.aggregate_workbook(
            ["Machine User ID", "Attendance Date", "In Time", "Out Time", "Subject ID"],
            [
                ["ESSL-1001", "2026-12-01", "09:00", "", "SUB-A"],
                ["ESSL-1001", "2026-12-01", "", "17:00", "SUB-B"],
            ],
        )
        self.assertEqual(stats["invalid"], 0)
        self.assertEqual(len(records), 1)
        self.assertIsNone(records[0]["subjectId"])
        self.assertEqual(records[0]["punches"], ["09:00:00", "17:00:00"])

    def test_out_only_workbook_needs_no_in_time_header(self):
        records, stats, _ = self.aggregate_workbook(
            ["Machine User ID", "Attendance Date", "Out Time"],
            [["ESSL-1001", "2026-12-01", "16:45"]],
        )
        self.assertEqual(stats["invalid"], 0)
        record = records[0]
        # The single known punch becomes In (earliest); no Out is copied.
        self.assertEqual(record["inTime"], "16:45:00")
        self.assertIsNone(record["outTime"])
        self.assertEqual(record["punchCount"], 1)

    def test_unsupported_and_duplicate_headers_fail_clearly(self):
        write_workbook(self.excel, [["x", "y"]], headers=["Foo", "Bar"])
        with self.assertRaises(sync.WorkbookError) as caught:
            sync.load_rows(self.excel)
        self.assertIn("Could not find an attendance header row", str(caught.exception))

        write_workbook(
            self.excel,
            [["ESSL-1001", "2026-12-01", "2026-12-01", "09:00"]],
            headers=["Machine User ID", "Attendance Date", "Date", "In Time"],
        )
        with self.assertRaises(sync.WorkbookError) as caught:
            sync.load_rows(self.excel)
        self.assertIn("Duplicate column", str(caught.exception))


# ---------------------------------------------------------------------------
# Configurable layout file
# ---------------------------------------------------------------------------


class LayoutFileTests(Phase3TestCase):
    def write_layout(self, payload) -> Path:
        path = self.root / "layout.json"
        path.write_text(json.dumps(payload), encoding="utf-8")
        return path

    def test_custom_aliases_load_and_sync(self):
        layout_path = self.write_layout(
            {
                "aliases": {
                    "machine user id": ["Badge No"],
                    "attendance date": ["Day"],
                    "punch time": ["Moment"],
                    "direction": ["Kind"],
                },
                "headerScanRows": 5,
            }
        )
        headers = ["Badge No", "Day", "Moment", "Kind"]
        rows = [
            ["ESSL-1001", "2026-12-01", "09:00:00", "IN"],
            ["ESSL-1001", "2026-12-01", "17:00:00", "OUT"],
        ]
        with FakeBackend() as backend:
            write_workbook(self.excel, rows, headers=headers)
            args = self.make_args(backend.url, layout_file=str(layout_path))
            self.assertEqual(sync.run_sync(args, self.logger), 0)
            sent = backend.sent_records()
            self.assertEqual(len(sent), 1)
            self.assertEqual(
                sent[0]["punchDirections"],
                {"09:00:00": "IN", "17:00:00": "OUT"},
            )

    def test_unknown_column_conflict_and_bad_scan_rows_are_config_errors(self):
        unknown = self.write_layout({"aliases": {"nonsense": ["X"]}})
        with self.assertRaises(sync.ConfigError):
            sync.ColumnLayout.from_file(unknown)

        conflict = self.write_layout({"aliases": {"punch time": ["Date"]}})
        with self.assertRaises(sync.ConfigError) as caught:
            sync.ColumnLayout.from_file(conflict)
        self.assertIn("configured for both", str(caught.exception))

        bad_scan = self.write_layout({"headerScanRows": 0})
        with self.assertRaises(sync.ConfigError):
            sync.ColumnLayout.from_file(bad_scan)

        missing = self.root / "missing-layout.json"
        args = self.make_args("http://127.0.0.1:1", layout_file=str(missing))
        with self.assertRaises(sync.ConfigError):
            sync.resolve_layout(args, self.logger)

    def test_replace_aliases_drops_defaults(self):
        layout_path = self.write_layout(
            {
                "replaceAliases": True,
                "aliases": {
                    "machine user id": ["Badge No"],
                    "attendance date": ["Day"],
                    "in time": ["Start"],
                },
            }
        )
        write_workbook(
            self.excel,
            [["ESSL-1001", "2026-12-01", "09:00"]],
            headers=["Machine User ID", "Attendance Date", "In Time"],
        )
        layout = sync.ColumnLayout.from_file(layout_path)
        with self.assertRaises(sync.WorkbookError):
            sync.load_rows(self.excel, layout=layout)


# ---------------------------------------------------------------------------
# Row validation and direction aggregation edge cases
# ---------------------------------------------------------------------------


class RowAndDirectionTests(Phase3TestCase):
    def punch_row(self, overrides=None):
        row = {
            "_row_number": 2,
            "machine user id": "ESSL-1001",
            "student name": "Aarav",
            "attendance date": "2026-12-01",
            "punch time": "09:00",
            "direction": "IN",
        }
        row.update(overrides or {})
        return row

    def test_missing_and_invalid_machine_ids_are_row_errors(self):
        parsed, errors, _ = sync.build_punch_row(
            self.punch_row({"machine user id": ""})
        )
        self.assertIsNone(parsed)
        self.assertTrue(any("Machine User ID is required" in e for e in errors))

        parsed, errors, _ = sync.build_punch_row(
            self.punch_row({"machine user id": "BAD ID!"})
        )
        self.assertIsNone(parsed)
        self.assertTrue(any("unsupported characters" in e for e in errors))

        # A bad row does not block valid rows in the same workbook.
        records, stats, _ = self.aggregate_workbook(
            ["Machine User ID", "Attendance Date", "Punch Time"],
            [
                ["", "2026-12-01", "09:00"],
                ["ESSL-1001", "2026-12-01", "09:00"],
            ],
        )
        self.assertEqual(stats["rows"], 2)
        self.assertEqual(stats["invalid"], 1)
        self.assertEqual(len(records), 1)

    def test_invalid_direction_and_absent_with_punch_are_errors(self):
        parsed, errors, _ = sync.build_punch_row(self.punch_row({"direction": "X"}))
        self.assertIsNone(parsed)
        self.assertTrue(any("Direction" in e for e in errors))

        parsed, errors, _ = sync.build_punch_row(
            self.punch_row({"status": "ABSENT"})
        )
        self.assertIsNone(parsed)
        self.assertTrue(any("ABSENT" in e for e in errors))

    def test_punch_datetime_must_match_explicit_date(self):
        parsed, errors, _ = sync.build_punch_row(
            self.punch_row(
                {
                    "punch time": None,
                    "direction": None,
                    "punch datetime": "2026-12-02 09:00:00",
                }
            )
        )
        self.assertIsNone(parsed)
        self.assertTrue(any("does not match" in e for e in errors))

    def test_direction_ignored_when_in_out_columns_define_it(self):
        parsed, errors, warnings = sync.build_punch_row(
            {
                "_row_number": 2,
                "machine user id": "ESSL-1001",
                "attendance date": "2026-12-01",
                "in time": "09:00",
                "out time": "17:00",
                "direction": "OUT",
            }
        )
        self.assertEqual(errors, [])
        assert parsed is not None
        self.assertEqual(parsed["directions"], {})
        self.assertTrue(any("Direction column ignored" in w for w in warnings))

    def make_group(self, punches, directions=None):
        return {
            "machineUserId": "ESSL-1001",
            "studentName": "Aarav",
            "date": "2026-12-01",
            "subjectId": None,
            "punches": set(punches),
            "directions": {
                time_value: {direction}
                for time_value, direction in (directions or {}).items()
            },
            "statuses": [],
            "rows": [2],
        }

    def test_anomalous_sequence_is_preserved_with_earliest_latest(self):
        group = self.make_group(
            ["09:00:00", "17:00:00"],
            {"09:00:00": "OUT", "17:00:00": "IN"},
        )
        with self.assertLogs(self.logger, level="WARNING") as logs:
            record = sync.build_aggregate_record(group, self.logger)
        self.assertTrue(any("does not start with IN" in m for m in logs.output))
        # Direction is preserved as supplied; check times stay earliest/latest.
        self.assertEqual(
            record["punchDirections"], {"09:00:00": "OUT", "17:00:00": "IN"}
        )
        self.assertEqual(record["inTime"], "09:00:00")
        self.assertEqual(record["outTime"], "17:00:00")
        self.assertEqual(record["status"], "PRESENT")

    def test_conflicting_and_partial_directions(self):
        group = self.make_group(["09:00:00", "17:00:00"])
        group["directions"] = {
            "09:00:00": {"IN", "OUT"},  # conflicting -> dropped for this punch
            "17:00:00": {"OUT"},
        }
        record = sync.build_aggregate_record(group, self.logger)
        self.assertEqual(record["punchDirections"], {"17:00:00": "OUT"})

    def test_no_direction_keeps_phase2_fingerprint(self):
        record = sync.build_aggregate_record(
            self.make_group(["09:02:00", "16:45:00"]), self.logger
        )
        payload = "\x1f".join(
            ["ESSL-1001", "2026-12-01", "", "PRESENT", "09:02:00,16:45:00"]
        )
        expected = hashlib.sha256(payload.encode("utf-8")).hexdigest()[:32]
        self.assertEqual(record["rowId"], expected)
        self.assertNotIn("punchDirections", record)

        with_directions = sync.build_aggregate_record(
            self.make_group(
                ["09:02:00", "16:45:00"],
                {"09:02:00": "IN", "16:45:00": "OUT"},
            ),
            self.logger,
        )
        self.assertNotEqual(with_directions["rowId"], expected)


# ---------------------------------------------------------------------------
# Mapping report (--mapping-report)
# ---------------------------------------------------------------------------


class MappingReportTests(Phase3TestCase):
    def setUp(self):
        super().setUp()
        self.report_path = self.root / "mapping-report.json"
        self.preview_map = {
            "ESSL-1001": {
                "machineUserId": "ESSL-1001",
                "status": "matched",
                "studentUid": "stuA",
                "field": "deviceUserId",
            },
            "iti2024002": {
                "machineUserId": "iti2024002",
                "status": "matched",
                "studentUid": "stuB",
                "field": "rollNumber",
            },
            "UNKNOWN-9": {"machineUserId": "UNKNOWN-9", "status": "unknown_student"},
            "INACTIVE-1": {
                "machineUserId": "INACTIVE-1",
                "status": "inactive",
                "studentUid": "stuInactive",
                "field": "deviceUserId",
            },
            "AMBIG-1": {
                "machineUserId": "AMBIG-1",
                "status": "ambiguous_student",
                "field": "deviceUserId",
                "matches": 2,
            },
        }

    def write_mapping_workbook(self, rows):
        write_workbook(
            self.excel,
            rows,
            headers=["Machine User ID", "Student Name", "Attendance Date", "In Time"],
        )

    def test_report_classifies_ids_and_exits_3_without_writes(self):
        self.write_mapping_workbook(
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "09:00"],
                ["ESSL-1001", "Aarav", "2026-12-02", "09:00"],
                ["iti2024002", "Diya", "2026-12-01", "09:00"],
                ["UNKNOWN-9", "Mystery", "2026-12-01", "09:00"],
                ["INACTIVE-1", "Old", "2026-12-01", "09:00"],
                ["AMBIG-1", "Amb", "2026-12-01", "09:00"],
                ["BAD ID!", "Bad", "2026-12-01", "09:00"],
                ["", "No Id", "2026-12-01", "09:00"],
            ]
        )
        with FakeBackend() as backend:
            backend.httpd.preview_map = dict(self.preview_map)
            args = self.make_args(
                backend.url, mapping_report=str(self.report_path)
            )
            code = sync.run_mapping_report(args, self.logger)

            self.assertEqual(code, 3)
            paths = [r["path"] for r in backend.requests]
            self.assertEqual(paths, ["/call/previewSyncMapping"])
            self.assertFalse(self.state.exists())

            report = json.loads(self.report_path.read_text(encoding="utf-8"))
            self.assertEqual(report["total"], 6)
            self.assertEqual(
                report["summary"],
                {
                    "matched": 2,
                    "unmatched": 1,
                    "ambiguous": 1,
                    "inactive": 1,
                    "invalid": 1,
                    "missingMachineUserIdRows": 1,
                },
            )
            by_id = {entry["machineUserId"]: entry for entry in report["results"]}
            self.assertEqual(by_id["ESSL-1001"]["status"], "matched")
            self.assertEqual(by_id["ESSL-1001"]["workbookRows"], [2, 3])
            self.assertEqual(by_id["iti2024002"]["field"], "rollNumber")
            self.assertEqual(by_id["UNKNOWN-9"]["status"], "unmatched")
            self.assertEqual(by_id["INACTIVE-1"]["status"], "inactive")
            self.assertEqual(by_id["AMBIG-1"]["status"], "ambiguous")
            self.assertEqual(by_id["BAD ID!"]["status"], "invalid")
            self.assertEqual(report["missingMachineUserIdRows"], [9])
            self.assertIn("never used for matching", report["notes"])

    def test_report_all_matched_exits_0(self):
        self.write_mapping_workbook(
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "09:00"],
                ["iti2024002", "Diya", "2026-12-01", "09:00"],
            ]
        )
        with FakeBackend() as backend:
            backend.httpd.preview_map = dict(self.preview_map)
            args = self.make_args(
                backend.url, mapping_report=str(self.report_path)
            )
            self.assertEqual(sync.run_mapping_report(args, self.logger), 0)
            report = json.loads(self.report_path.read_text(encoding="utf-8"))
            self.assertEqual(report["summary"]["matched"], 2)
            self.assertEqual(report["summary"]["unmatched"], 0)

    def test_report_with_only_missing_ids_never_calls_backend(self):
        self.write_mapping_workbook([["", "No Id", "2026-12-01", "09:00"]])
        with FakeBackend() as backend:
            args = self.make_args(
                backend.url, mapping_report=str(self.report_path)
            )
            self.assertEqual(sync.run_mapping_report(args, self.logger), 3)
            self.assertEqual(backend.requests, [])
            report = json.loads(self.report_path.read_text(encoding="utf-8"))
            self.assertEqual(report["total"], 0)
            self.assertEqual(report["summary"]["missingMachineUserIdRows"], 1)

    def test_report_auth_failure_exits_4_and_writes_nothing(self):
        self.write_mapping_workbook([["ESSL-1001", "Aarav", "2026-12-01", "09:00"]])
        with FakeBackend(mode="unauthorized") as backend:
            args = self.make_args(
                backend.url, mapping_report=str(self.report_path), max_retries=0
            )
            self.assertEqual(sync.run_mapping_report(args, self.logger), 4)
            self.assertFalse(self.report_path.exists())

    def test_collect_machine_user_ids_groups_rows(self):
        ids, missing = sync.collect_machine_user_ids(
            [
                {"_row_number": 2, "machine user id": "ESSL-1001"},
                {"_row_number": 3, "machine user id": "ESSL-1001"},
                {"_row_number": 4, "machine user id": "  "},
                {"_row_number": 5, "machine user id": 1001},
            ]
        )
        self.assertEqual(ids["ESSL-1001"], [2, 3])
        self.assertEqual(ids["1001"], [5])
        self.assertEqual(missing, [4])


# ---------------------------------------------------------------------------
# End-to-end through run_sync with the fake backend
# ---------------------------------------------------------------------------


class EndToEndPhase3Tests(Phase3TestCase):
    def test_unknown_inactive_ambiguous_do_not_block_valid_rows(self):
        write_workbook(
            self.excel,
            [
                ["UNKNOWN-9", "2026-12-01", "09:00"],
                ["INACTIVE-1", "2026-12-01", "09:00"],
                ["AMBIG-1", "2026-12-01", "09:00"],
                ["ESSL-1001", "2026-12-01", "09:00"],
            ],
            headers=["Machine User ID", "Attendance Date", "Punch Time"],
        )
        with FakeBackend() as backend:
            self.assertEqual(
                sync.run_sync(self.make_args(backend.url), self.logger), 0
            )
            self.assertEqual(list(backend.records), ["stuA_2026-12-01_GENERAL"])
            state = sync.SyncState(self.state)
            statuses = {entry["status"] for entry in state.processed.values()}
            self.assertTrue(
                {"unknown_student", "inactive_student", "ambiguous_student", "synced"}
                <= statuses
            )

    def test_manual_attendance_survives_direction_workbook(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "2026-12-01", "09:00", "IN"],
                ["ESSL-1001", "2026-12-01", "17:00", "OUT"],
            ],
            headers=["Machine User ID", "Attendance Date", "Punch Time", "Direction"],
        )
        with FakeBackend() as backend:
            backend.records["stuA_2026-12-01_GENERAL"] = {
                "studentUid": "stuA",
                "date": "2026-12-01",
                "status": "LATE",
                "markedBy": "teacher-uid",
                "notes": "Manual attendance",
            }
            args = self.make_args(backend.url)
            self.assertEqual(sync.run_sync(args, self.logger), 0)
            sent = backend.sent_records()
            self.assertEqual(
                sent[0]["punchDirections"],
                {"09:00:00": "IN", "17:00:00": "OUT"},
            )
            preserved = backend.records["stuA_2026-12-01_GENERAL"]
            self.assertEqual(preserved["status"], "LATE")
            self.assertEqual(preserved["markedBy"], "teacher-uid")
            self.assertNotIn("punches", preserved)
            self.assertNotIn("punchDirections", preserved)

    def test_direction_added_later_resends_and_updates(self):
        headers_plain = ["Machine User ID", "Attendance Date", "Punch Time"]
        rows_plain = [
            ["ESSL-1001", "2026-12-01", "09:00"],
            ["ESSL-1001", "2026-12-01", "17:00"],
        ]
        with FakeBackend() as backend:
            write_workbook(self.excel, rows_plain, headers=headers_plain)
            args = self.make_args(backend.url)
            self.assertEqual(sync.run_sync(args, self.logger), 0)
            doc_id = "stuA_2026-12-01_GENERAL"
            self.assertNotIn("punchDirections", backend.records[doc_id])

            headers_dir = headers_plain + ["Direction"]
            rows_dir = [
                ["ESSL-1001", "2026-12-01", "09:00", "IN"],
                ["ESSL-1001", "2026-12-01", "17:00", "OUT"],
            ]
            write_workbook(self.excel, rows_dir, headers=headers_dir)
            self.assertEqual(sync.run_sync(args, self.logger), 0)
            self.assertEqual(
                backend.records[doc_id]["punchDirections"],
                {"09:00:00": "IN", "17:00:00": "OUT"},
            )
            state = sync.SyncState(self.state)
            self.assertIn(
                "updated",
                {entry["status"] for entry in state.processed.values()},
            )

    def test_multiple_punches_across_mixed_text_formats(self):
        records, stats, _ = self.aggregate_workbook(
            ["Machine User ID", "Attendance Date", "In Time", "Out Time"],
            [
                ["ESSL-1001", "01-12-2026", "09:02:30", ""],
                ["ESSL-1001", "2026-12-01", "", "12.30"],
                ["ESSL-1001", "01/12/2026", "", "5:45 PM"],
            ],
        )
        self.assertEqual(stats["invalid"], 0)
        self.assertEqual(len(records), 1)
        self.assertEqual(
            records[0]["punches"], ["09:02:30", "12:30:00", "17:45:00"]
        )

    def test_invalid_date_row_is_skipped_not_fatal(self):
        records, stats, _ = self.aggregate_workbook(
            ["Machine User ID", "Attendance Date", "Punch Time"],
            [
                ["ESSL-1001", "31-02-2026", "09:00"],
                ["ESSL-1002", "2026-12-01", "25:00"],
                ["ESSL-1001", "2026-12-01", "09:00"],
            ],
        )
        self.assertEqual(stats["rows"], 3)
        self.assertEqual(stats["invalid"], 2)
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["machineUserId"], "ESSL-1001")


if __name__ == "__main__":
    unittest.main(verbosity=2)
