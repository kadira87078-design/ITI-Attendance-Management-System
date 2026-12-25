"""Phase 2 tests: multi-punch aggregation and reliable Excel monitoring.

Run from the attendance-sync directory:
    python -m unittest discover -s tests -v

The fake backend below is an in-process HTTP server with an in-memory
attendance store. It implements the sync endpoint contract (create, update on
punch superset, duplicate, manual conflict) so the real client code runs
end-to-end without Firebase or the internet.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
from argparse import Namespace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from openpyxl import Workbook, load_workbook

SYNC_DIR = Path(__file__).resolve().parents[1]
if str(SYNC_DIR) not in sys.path:
    sys.path.insert(0, str(SYNC_DIR))

import sync_attendance as sync  # noqa: E402


HEADERS = ["Machine User ID", "Student Name", "Attendance Date", "In Time", "Out Time"]
STUDENT_MAP = {
    "ESSL-1001": "stuA",
    "ESSL-1002": "stuB",
    "ITI2024003": "stuC",
}


def write_workbook(
    path: Path,
    rows: list[list[object]],
    headers: list[str] | None = None,
) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(headers or HEADERS)
    for row in rows:
        sheet.append(row)
    workbook.save(path)


def append_row(path: Path, row: list[object]) -> None:
    workbook = load_workbook(path)
    try:
        workbook.active.append(row)
        workbook.save(path)
    finally:
        workbook.close()


class FakeSyncBackend(BaseHTTPRequestHandler):
    server_version = "Phase2Stub/1.0"

    def do_POST(self):  # noqa: N802 (http.server API)
        length = int(self.headers.get("Content-Length", "0"))
        payload = json.loads(self.rfile.read(length).decode("utf-8"))
        self.server.requests.append(payload)

        mode = self.server.mode
        if mode == "fail":
            self.send_response(503)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"error":{"status":"UNAVAILABLE","message":"down"}}')
            return
        if mode == "unauthorized":
            self.send_response(401)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"error":{"status":"UNAUTHENTICATED","message":"no"}}')
            return

        records = payload.get("data", {}).get("records", [])
        results = []
        for index, record in enumerate(records):
            row_id = record.get("rowId")
            uid = self.server.student_map.get(record.get("machineUserId"))
            if uid is None:
                results.append(
                    {"index": index, "rowId": row_id, "status": "unknown_student"}
                )
                continue

            doc_id = (
                f"{uid}_{record['date']}_{record.get('subjectId') or 'GENERAL'}"
            )
            punches = sorted(
                set(
                    record.get("punches")
                    or [
                        value
                        for value in (record.get("inTime"), record.get("outTime"))
                        if value
                    ]
                )
            )
            existing = self.server.records.get(doc_id)

            if existing is None:
                self.server.records[doc_id] = {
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
                status = "synced"
            elif existing.get("source") in (None, "", "MANUAL", "PRINCIPAL", "TEACHER"):
                status = "manual_conflict"
            elif (
                existing.get("source") == "MACHINE"
                and existing.get("ingestion") == "EXCEL_SYNC"
            ):
                current = set(existing.get("punches") or [])
                if len(punches) > len(current) and current <= set(punches):
                    existing.update(
                        {
                            "status": record["status"],
                            "checkInTime": record.get("inTime"),
                            "checkOutTime": record.get("outTime"),
                            "punches": punches,
                            "punchCount": len(punches),
                        }
                    )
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

        body = json.dumps(
            {
                "result": {
                    "success": True,
                    "batchId": "batch-fake",
                    "deviceId": self.headers.get("X-Sync-Device-Id"),
                    "received": len(records),
                    "results": results,
                }
            }
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):  # silence the test server
        pass


class FakeBackend:
    def __init__(self, mode: str = "ok"):
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), FakeSyncBackend)
        self.httpd.mode = mode
        self.httpd.requests = []
        self.httpd.records = {}
        self.httpd.student_map = dict(STUDENT_MAP)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    @property
    def url(self) -> str:
        host, port = self.httpd.server_address
        return f"http://{host}:{port}"

    @property
    def requests(self):
        # Only syncAttendance payloads (with data.records). The post-sync
        # Excel archive hook also reads from the backend (student
        # listing/history); those reads must not inflate sync counts.
        return [
            r
            for r in self.httpd.requests
            if isinstance(r.get("data"), dict) and "records" in r["data"]
        ]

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
        return self.requests[request_index]["data"]["records"]

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)


class Phase2TestCase(unittest.TestCase):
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
        }
        values.update(overrides)
        return Namespace(**values)


# ---------------------------------------------------------------------------
# Multi-punch aggregation
# ---------------------------------------------------------------------------


class AggregationTests(Phase2TestCase):
    def test_multiple_punches_use_earliest_and_latest(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "09:02", ""],
                ["ESSL-1001", "Aarav", "2026-12-01", "12:30", ""],
                ["ESSL-1001", "Aarav", "2026-12-01", "", "16:45"],
            ],
        )
        with FakeBackend() as backend:
            self.assertEqual(sync.run_sync(self.make_args(backend.url), self.logger), 0)
            sent = backend.sent_records()
            self.assertEqual(len(sent), 1)
            record = sent[0]
            self.assertEqual(record["inTime"], "09:02:00")
            self.assertEqual(record["outTime"], "16:45:00")
            self.assertEqual(
                record["punches"], ["09:02:00", "12:30:00", "16:45:00"]
            )
            self.assertEqual(record["punchCount"], 3)
            self.assertEqual(len(backend.records), 1)

    def test_repeated_punch_timestamps_are_deduplicated(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "09:02", ""],
                ["ESSL-1001", "Aarav", "2026-12-01", "09:02", ""],
                ["ESSL-1001", "Aarav", "2026-12-01", "", "16:45"],
                ["ESSL-1001", "Aarav", "2026-12-01", "", "16:45"],
            ],
        )
        with FakeBackend() as backend:
            self.assertEqual(sync.run_sync(self.make_args(backend.url), self.logger), 0)
            sent = backend.sent_records()
            self.assertEqual(sent[0]["punches"], ["09:02:00", "16:45:00"])
            self.assertEqual(sent[0]["punchCount"], 2)

            # Re-running the same workbook sends nothing.
            self.assertEqual(sync.run_sync(self.make_args(backend.url), self.logger), 0)
            self.assertEqual(len(backend.requests), 1)

    def test_single_punch_does_not_invent_a_check_out(self):
        write_workbook(
            self.excel, [["ESSL-1001", "Aarav", "2026-12-01", "09:02", ""]]
        )
        with FakeBackend() as backend:
            self.assertEqual(sync.run_sync(self.make_args(backend.url), self.logger), 0)
            record = backend.sent_records()[0]
            self.assertEqual(record["inTime"], "09:02:00")
            self.assertIsNone(record["outTime"])
            self.assertEqual(record["punchCount"], 1)
            self.assertIsNone(backend.records["stuA_2026-12-01_GENERAL"]["checkOutTime"])

    def test_in_and_out_rows_combine_without_inventing(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "", "16:45"],
                ["ESSL-1001", "Aarav", "2026-12-01", "09:02", ""],
            ],
        )
        with FakeBackend() as backend:
            self.assertEqual(sync.run_sync(self.make_args(backend.url), self.logger), 0)
            record = backend.sent_records()[0]
            self.assertEqual(record["inTime"], "09:02:00")
            self.assertEqual(record["outTime"], "16:45:00")

    def test_multiple_students_become_separate_records(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "09:00", ""],
                ["ESSL-1001", "Aarav", "2026-12-01", "", "16:30"],
                ["ESSL-1002", "Diya", "2026-12-01", "09:10", ""],
                ["ESSL-1002", "Diya", "2026-12-01", "", "16:40"],
            ],
        )
        with FakeBackend() as backend:
            self.assertEqual(sync.run_sync(self.make_args(backend.url), self.logger), 0)
            sent = backend.sent_records()
            self.assertEqual(len(sent), 2)
            by_id = {record["machineUserId"]: record for record in sent}
            self.assertEqual(by_id["ESSL-1001"]["outTime"], "16:30:00")
            self.assertEqual(by_id["ESSL-1002"]["inTime"], "09:10:00")
            self.assertEqual(len(backend.records), 2)

    def test_absent_row_without_punches(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "", "", "ABSENT"],
            ],
            headers=HEADERS + ["Status"],
        )
        with FakeBackend() as backend:
            self.assertEqual(sync.run_sync(self.make_args(backend.url), self.logger), 0)
            record = backend.sent_records()[0]
            self.assertEqual(record["status"], "ABSENT")
            self.assertEqual(record["punches"], [])
            self.assertIsNone(record["inTime"])
            self.assertIsNone(record["outTime"])

    def test_late_punch_updates_the_same_document(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "09:00", ""],
                ["ESSL-1001", "Aarav", "2026-12-01", "", "16:00"],
            ],
        )
        with FakeBackend() as backend:
            args = self.make_args(backend.url)
            self.assertEqual(sync.run_sync(args, self.logger), 0)
            doc_id = "stuA_2026-12-01_GENERAL"
            self.assertEqual(backend.records[doc_id]["checkOutTime"], "16:00:00")

            append_row(self.excel, ["ESSL-1001", "Aarav", "2026-12-01", "", "17:30"])
            self.assertEqual(sync.run_sync(args, self.logger), 0)

            self.assertEqual(len(backend.requests), 2)
            self.assertEqual(len(backend.records), 1)
            updated = backend.records[doc_id]
            self.assertEqual(updated["checkOutTime"], "17:30:00")
            self.assertEqual(
                updated["punches"], ["09:00:00", "16:00:00", "17:30:00"]
            )
            state = sync.SyncState(self.state)
            self.assertEqual(len(state.processed), 1)
            self.assertEqual(
                next(iter(state.processed.values()))["status"], "updated"
            )


# ---------------------------------------------------------------------------
# Reliable Excel monitoring
# ---------------------------------------------------------------------------


class MonitoringTests(Phase2TestCase):
    def test_workbook_open_is_retried_after_a_lock(self):
        write_workbook(self.excel, [["ESSL-1001", "Aarav", "2026-12-01", "09:02", ""]])
        original = sync.openpyxl.load_workbook
        calls = {"count": 0}

        def flaky(*args, **kwargs):
            calls["count"] += 1
            if calls["count"] <= 2:
                raise PermissionError("the file is locked by Excel")
            return original(*args, **kwargs)

        with mock.patch.object(sync.openpyxl, "load_workbook", side_effect=flaky):
            rows = sync.load_rows_with_retry(
                self.excel, self.logger, attempts=3, base_delay=0
            )
        self.assertEqual(len(rows), 1)
        self.assertEqual(calls["count"], 3)

    def test_workbook_open_gives_up_after_attempts(self):
        write_workbook(self.excel, [["ESSL-1001", "Aarav", "2026-12-01", "09:02", ""]])

        def locked(*args, **kwargs):
            raise PermissionError("still locked")

        with mock.patch.object(sync.openpyxl, "load_workbook", side_effect=locked):
            with self.assertRaises(sync.WorkbookError):
                sync.load_rows_with_retry(
                    self.excel, self.logger, attempts=2, base_delay=0
                )

    def test_watcher_detects_new_rows_and_file_replacement(self):
        write_workbook(self.excel, [["ESSL-1001", "Aarav", "2026-12-01", "09:00", ""]])
        calls = []

        def fake_sync(args, logger):
            calls.append(sync.file_signature(Path(args.excel)))
            return 0

        watcher = sync.WorkbookWatcher(
            self.make_args("http://127.0.0.1:1"),
            self.logger,
            sync_fn=fake_sync,
            sleep_fn=lambda _seconds: None,
        )

        self.assertEqual(watcher.step(), "synced")
        self.assertEqual(watcher.step(), "unchanged")
        self.assertEqual(len(calls), 1)

        append_row(self.excel, ["ESSL-1001", "Aarav", "2026-12-01", "", "16:00"])
        self.assertEqual(watcher.step(), "synced")
        self.assertEqual(len(calls), 2)

        # Replace the workbook the same way Excel does: write a new file and
        # atomically move it over the monitored path.
        replacement = self.root / "replacement.xlsx"
        write_workbook(
            replacement, [["ESSL-1002", "Diya", "2026-12-02", "09:05", "16:35"]]
        )
        os.replace(replacement, self.excel)
        self.assertEqual(watcher.step(), "synced")
        self.assertEqual(len(calls), 3)

    def test_watcher_waits_while_the_workbook_is_still_being_written(self):
        write_workbook(self.excel, [["ESSL-1001", "Aarav", "2026-12-01", "09:00", ""]])
        calls = []
        modified = {"done": False}

        def writer(_seconds):
            if not modified["done"]:
                append_row(
                    self.excel, ["ESSL-1001", "Aarav", "2026-12-01", "", "16:00"]
                )
                modified["done"] = True

        watcher = sync.WorkbookWatcher(
            self.make_args("http://127.0.0.1:1", interval=1.0),
            self.logger,
            sync_fn=lambda args, logger: calls.append(True) or 0,
            sleep_fn=writer,
        )

        self.assertEqual(watcher.step(), "changing")
        self.assertEqual(calls, [])
        self.assertEqual(watcher.step(), "synced")
        self.assertEqual(calls, [True])

    def test_watcher_retries_a_failed_sync_with_backoff(self):
        write_workbook(self.excel, [["ESSL-1001", "Aarav", "2026-12-01", "09:00", ""]])
        outcomes = [1, 0]
        sleeps = []

        watcher = sync.WorkbookWatcher(
            self.make_args("http://127.0.0.1:1", interval=2.0),
            self.logger,
            sync_fn=lambda args, logger: outcomes.pop(0),
            sleep_fn=sleeps.append,
        )

        self.assertEqual(watcher.step(), "retry")
        self.assertIsNone(watcher.last_signature)
        self.assertGreaterEqual(sleeps[-1], 2.0)

        self.assertEqual(watcher.step(), "synced")
        self.assertIsNotNone(watcher.last_signature)

    def test_watcher_stops_on_authentication_failure(self):
        write_workbook(self.excel, [["ESSL-1001", "Aarav", "2026-12-01", "09:00", ""]])
        watcher = sync.WorkbookWatcher(
            self.make_args("http://127.0.0.1:1"),
            self.logger,
            sync_fn=lambda args, logger: 4,
            sleep_fn=lambda _seconds: None,
        )
        self.assertEqual(watcher.run(max_steps=5), 4)


# ---------------------------------------------------------------------------
# Retry, restart and manual-conflict recovery
# ---------------------------------------------------------------------------


class RecoveryTests(Phase2TestCase):
    def test_backend_outage_leaves_rows_pending_and_recovery_syncs_once(self):
        write_workbook(
            self.excel,
            [["ESSL-1001", "Aarav", "2026-12-01", "09:00", ""]],
        )
        with FakeBackend(mode="fail") as backend:
            args = self.make_args(backend.url, max_retries=0)
            self.assertEqual(sync.run_sync(args, self.logger), 2)
            self.assertEqual(sync.SyncState(self.state).processed, {})
            self.assertEqual(backend.records, {})

            backend.mode = "ok"
            self.assertEqual(sync.run_sync(args, self.logger), 0)
            self.assertEqual(len(backend.records), 1)
            self.assertEqual(len(backend.requests), 2)

    def test_fatal_auth_failure_exits_4_and_keeps_rows_pending(self):
        write_workbook(
            self.excel,
            [["ESSL-1001", "Aarav", "2026-12-01", "09:00", ""]],
        )
        with FakeBackend(mode="unauthorized") as backend:
            code = sync.run_sync(
                self.make_args(backend.url, max_retries=3), self.logger
            )
            self.assertEqual(code, 4)
            self.assertEqual(len(backend.requests), 1)  # not retried
            self.assertEqual(sync.SyncState(self.state).processed, {})

    def test_restart_after_commit_before_state_save_stays_idempotent(self):
        write_workbook(
            self.excel,
            [["ESSL-1001", "Aarav", "2026-12-01", "09:00", ""]],
        )
        with FakeBackend() as backend:
            args = self.make_args(backend.url)
            self.assertEqual(sync.run_sync(args, self.logger), 0)
            self.assertEqual(len(backend.records), 1)

            # Simulate a crash after the backend committed but before the
            # state file was written.
            self.state.unlink()
            self.assertEqual(sync.run_sync(args, self.logger), 0)

            self.assertEqual(len(backend.records), 1)
            statuses = [record["status"] for record in backend.requests[-1]["data"]["records"]]
            self.assertTrue(statuses)
            state = sync.SyncState(self.state)
            self.assertIn(
                "duplicate", {entry["status"] for entry in state.processed.values()}
            )

    def test_manual_attendance_is_preserved_and_not_retried_automatically(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "09:00", ""],
                ["ESSL-1001", "Aarav", "2026-12-01", "", "16:30"],
            ],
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
            self.assertEqual(len(backend.requests), 1)
            preserved = backend.records["stuA_2026-12-01_GENERAL"]
            self.assertEqual(preserved["status"], "LATE")
            self.assertEqual(preserved["markedBy"], "teacher-uid")
            self.assertNotIn("punches", preserved)

            state = sync.SyncState(self.state)
            self.assertIn(
                "manual_conflict",
                {entry["status"] for entry in state.processed.values()},
            )

            # A repeat run does not resend or touch the manual record.
            self.assertEqual(sync.run_sync(args, self.logger), 0)
            self.assertEqual(len(backend.requests), 1)

    def test_invalid_and_unknown_rows_do_not_block_valid_students(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "not-a-date", "09:00", ""],
                ["UNKNOWN-1", "Mystery", "2026-12-01", "09:00", ""],
                ["ESSL-1002", "Diya", "2026-12-01", "09:10", ""],
                ["ESSL-1002", "Diya", "2026-12-01", "", "16:40"],
            ],
        )
        with FakeBackend() as backend:
            self.assertEqual(sync.run_sync(self.make_args(backend.url), self.logger), 0)
            sent = backend.sent_records()
            self.assertEqual(
                sorted(record["machineUserId"] for record in sent),
                ["ESSL-1002", "UNKNOWN-1"],
            )
            self.assertEqual(len(backend.records), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
