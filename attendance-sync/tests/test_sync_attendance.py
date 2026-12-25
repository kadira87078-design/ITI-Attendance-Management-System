"""Tests for the eSSL Excel sync program (no Firebase, no production calls).

Run from the attendance-sync directory:
    python -m unittest discover -s tests -v
"""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
from argparse import Namespace
from datetime import date, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from openpyxl import Workbook

SYNC_DIR = Path(__file__).resolve().parents[1]
if str(SYNC_DIR) not in sys.path:
    sys.path.insert(0, str(SYNC_DIR))

import sync_attendance as sync  # noqa: E402


HEADERS = ["Machine User ID", "Student Name", "Attendance Date", "In Time", "Out Time"]


def write_workbook(path: Path, rows: list[list[object]]) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(HEADERS)
    for row in rows:
        sheet.append(row)
    workbook.save(path)


class StubBackend(BaseHTTPRequestHandler):
    server_version = "SyncStub/1.0"

    def do_POST(self):  # noqa: N802 (http.server API)
        length = int(self.headers.get("Content-Length", "0"))
        payload = json.loads(self.rfile.read(length).decode("utf-8"))
        self.server.requests.append(
            {
                "path": self.path,
                "headers": dict(self.headers),
                "payload": payload,
            }
        )

        if self.server.mode == "fail":
            self.send_response(503)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"error":{"status":"UNAVAILABLE","message":"down"}}')
            return
        if self.server.mode == "unauthorized":
            self.send_response(401)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"error":{"status":"UNAUTHENTICATED","message":"no"}}')
            return

        records = payload.get("data", {}).get("records", [])
        results = []
        for index, record in enumerate(records):
            row_id = record.get("rowId")
            if record.get("machineUserId") == "UNKNOWN-1":
                results.append(
                    {
                        "index": index,
                        "rowId": row_id,
                        "status": "unknown_student",
                    }
                )
            elif row_id in self.server.seen:
                results.append(
                    {
                        "index": index,
                        "rowId": row_id,
                        "status": "duplicate",
                        "studentUid": "stu1",
                        "attendanceRecordId": "stu1_2026-12-01_GENERAL",
                    }
                )
            else:
                self.server.seen.add(row_id)
                results.append(
                    {
                        "index": index,
                        "rowId": row_id,
                        "status": "synced",
                        "studentUid": "stu1",
                        "attendanceRecordId": f"stu1_{record.get('date')}_GENERAL",
                    }
                )

        body = json.dumps(
            {
                "result": {
                    "success": True,
                    "batchId": "batch-stub",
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


class StubServer:
    def __init__(self, mode: str = "ok"):
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), StubBackend)
        self.httpd.mode = mode
        self.httpd.requests = []
        self.httpd.seen = set()
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    @property
    def url(self) -> str:
        host, port = self.httpd.server_address
        return f"http://{host}:{port}"

    @property
    def requests(self):
        return self.httpd.requests

    @property
    def sync_requests(self):
        # Requests to the syncAttendance endpoint only. The post-sync Excel
        # archive hook also reads from the backend (student listing/history);
        # those reads are expected and must not inflate sync counts.
        return [r for r in self.httpd.requests if r["path"].endswith("/call/syncAttendance")]

    @property
    def mode(self):
        return self.httpd.mode

    @mode.setter
    def mode(self, value: str):
        self.httpd.mode = value

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)


class SyncTestCase(unittest.TestCase):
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
            "max_retries": 2,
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


class ParsingTests(SyncTestCase):
    def test_parse_date_and_time_formats(self):
        self.assertEqual(sync.parse_date("2026-12-01"), "2026-12-01")
        self.assertEqual(sync.parse_date("01-12-2026"), "2026-12-01")
        self.assertEqual(sync.parse_date(date(2026, 12, 2)), "2026-12-02")
        self.assertEqual(sync.parse_time("09:02"), "09:02:00")
        self.assertEqual(sync.parse_time("9.05"), "09:05:00")
        self.assertEqual(sync.parse_time(time(16, 45)), "16:45:00")
        self.assertIsNone(sync.parse_time(None))
        with self.assertRaises(ValueError):
            sync.parse_date("31-02-2026")
        with self.assertRaises(ValueError):
            sync.parse_time("25:00")

    def test_build_record_valid_and_invalid(self):
        row = {
            "_row_number": 2,
            "machine user id": "ESSL-1001",
            "student name": "Aarav Sharma",
            "attendance date": "2026-12-01",
            "in time": "09:02",
            "out time": "16:45",
            "status": None,
        }
        record, errors, _ = sync.build_record(row)
        self.assertEqual(errors, [])
        self.assertIsNotNone(record)
        assert record is not None
        self.assertEqual(record["status"], "PRESENT")
        self.assertEqual(record["inTime"], "09:02:00")
        self.assertTrue(record["rowId"])

        bad, errors, _ = sync.build_record({**row, "attendance date": "not-a-date"})
        self.assertIsNone(bad)
        self.assertTrue(any("date" in message.lower() for message in errors))

        missing_in, errors, _ = sync.build_record(
            {**row, "in time": None, "status": "PRESENT"}
        )
        self.assertIsNone(missing_in)
        self.assertTrue(any("In Time is required" in message for message in errors))

        absent_with_time, errors, _ = sync.build_record(
            {**row, "status": "ABSENT"}
        )
        self.assertIsNone(absent_with_time)
        self.assertTrue(any("ABSENT" in message for message in errors))

    def test_absent_row_without_times(self):
        record, errors, _ = sync.build_record(
            {
                "_row_number": 2,
                "machine user id": "ESSL-1001",
                "attendance date": "2026-12-01",
                "in time": None,
                "out time": None,
                "status": "ABSENT",
            }
        )
        self.assertEqual(errors, [])
        assert record is not None
        self.assertEqual(record["status"], "ABSENT")
        self.assertIsNone(record["inTime"])

    def test_load_sample_workbook(self):
        rows = sync.load_rows(SYNC_DIR / "sample_attendance.xlsx")
        self.assertEqual(len(rows), 6)
        self.assertEqual(rows[0]["machine user id"], "ESSL-1001")
        records = [sync.build_record(row)[0] for row in rows]
        self.assertTrue(all(record is not None for record in records))


class StateTests(SyncTestCase):
    def test_state_roundtrip_and_retry_skipped(self):
        state = sync.SyncState(self.state)
        state.mark("fp-synced", "synced", studentUid="stu1")
        state.mark("fp-unknown", "unknown_student")
        state.mark("fp-invalid", "invalid")
        state.save()

        reloaded = sync.SyncState(self.state)
        self.assertTrue(reloaded.is_processed("fp-synced"))
        self.assertTrue(reloaded.is_processed("fp-unknown"))
        self.assertEqual(reloaded.forget_skipped(), 2)
        self.assertFalse(reloaded.is_processed("fp-unknown"))
        self.assertTrue(reloaded.is_processed("fp-synced"))
        reloaded.save()
        self.assertEqual(
            json.loads(self.state.read_text(encoding="utf-8"))["processed"].keys(),
            {"fp-synced"},
        )

    def test_prepare_records_skips_processed_and_duplicate_rows(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "09:02", "16:45"],
                ["ESSL-1001", "Aarav", "2026-12-01", "09:02", "16:45"],
                ["ESSL-1002", "Diya", "2026-12-01", "08:58", "16:50"],
            ],
        )
        rows = sync.load_rows(self.excel)
        state = sync.SyncState(self.state)
        first_record, _, _ = sync.build_record(rows[0])
        assert first_record is not None
        state.mark(first_record["rowId"], "synced")

        new_records, stats = sync.prepare_records(rows, state, self.logger)
        self.assertEqual(stats["rows"], 3)
        self.assertEqual(stats["alreadyProcessed"], 1)
        self.assertEqual(stats["duplicateInFile"], 1)
        self.assertEqual(stats["new"], 1)
        self.assertEqual(new_records[0]["machineUserId"], "ESSL-1002")


class BackendClientTests(SyncTestCase):
    def test_retries_transient_failure_then_succeeds(self):
        with StubServer(mode="fail") as stub:
            client = sync.SyncClient(
                sync.BackendConfig(
                    base_url=stub.url,
                    device_id="sync-pc-test",
                    key="test-key",
                    timeout=5.0,
                    max_retries=1,
                    retry_delay=0.0,
                ),
                self.logger,
            )
            # First call fails twice (initial + retry), so it raises.
            with self.assertRaises(sync.BackendError):
                client.send([{"rowId": "r1"}])

            stub.mode = "ok"
            result = client.send([{"rowId": "r1"}])
            self.assertTrue(result["success"])

    def test_fatal_auth_error_is_not_retried(self):
        with StubServer(mode="unauthorized") as stub:
            client = sync.SyncClient(
                sync.BackendConfig(
                    base_url=stub.url,
                    device_id="sync-pc-test",
                    key="wrong",
                    timeout=5.0,
                    max_retries=3,
                    retry_delay=0.0,
                ),
                self.logger,
            )
            with self.assertRaises(sync.BackendError) as caught:
                client.send([{"rowId": "r1"}])
            self.assertTrue(caught.exception.fatal)
            self.assertEqual(len(stub.requests), 1)


class EndToEndTests(SyncTestCase):
    def test_dry_run_sends_nothing_and_leaves_state(self):
        write_workbook(
            self.excel, [["ESSL-1001", "Aarav", "2026-12-01", "09:02", "16:45"]]
        )
        with StubServer() as stub:
            code = sync.run_sync(self.make_args(stub.url, dry_run=True), self.logger)
            self.assertEqual(code, 0)
            self.assertEqual(stub.requests, [])
            self.assertFalse(self.state.exists())

    def test_valid_rows_sync_then_repeat_run_is_idempotent(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "2026-12-01", "09:02", "16:45"],
                ["ESSL-1002", "Diya", "2026-12-01", "08:58", "16:50"],
            ],
        )
        with StubServer() as stub:
            code = sync.run_sync(self.make_args(stub.url), self.logger)
            self.assertEqual(code, 0)
            self.assertEqual(len(stub.sync_requests), 1)
            sent = stub.sync_requests[0]["payload"]["data"]["records"]
            self.assertEqual(len(sent), 2)
            self.assertEqual(stub.sync_requests[0]["headers"]["X-Sync-Device-Id"], "sync-pc-test")
            self.assertEqual(stub.sync_requests[0]["headers"]["X-Sync-Key"], "test-key")

            state = sync.SyncState(self.state)
            self.assertTrue(state.is_processed(sent[0]["rowId"]))
            self.assertTrue(state.is_processed(sent[1]["rowId"]))

            # Same workbook again: no new request.
            code = sync.run_sync(self.make_args(stub.url), self.logger)
            self.assertEqual(code, 0)
            self.assertEqual(len(stub.sync_requests), 1)

    def test_missing_state_replays_and_server_dedupes(self):
        write_workbook(
            self.excel, [["ESSL-1001", "Aarav", "2026-12-01", "09:02", "16:45"]]
        )
        with StubServer() as stub:
            self.assertEqual(sync.run_sync(self.make_args(stub.url), self.logger), 0)
            self.state.unlink()
            self.assertEqual(sync.run_sync(self.make_args(stub.url), self.logger), 0)
            self.assertEqual(len(stub.sync_requests), 2)
            second = stub.sync_requests[1]["payload"]["data"]["records"]
            self.assertEqual(len(second), 1)

    def test_invalid_and_unknown_rows_do_not_stop_valid_rows(self):
        write_workbook(
            self.excel,
            [
                ["ESSL-1001", "Aarav", "not-a-date", "09:02", "16:45"],
                ["UNKNOWN-1", "Mystery", "2026-12-01", "09:00", "16:00"],
                ["ESSL-1002", "Diya", "2026-12-01", "08:58", "16:50"],
                ["ESSL-1003", "No In Time", "2026-12-01", "", ""],
            ],
        )
        with StubServer() as stub:
            code = sync.run_sync(self.make_args(stub.url), self.logger)
            self.assertEqual(code, 0)
            sent = stub.sync_requests[0]["payload"]["data"]["records"]
            self.assertEqual(len(sent), 2)  # unknown + valid; two invalid rows
            self.assertEqual(
                [record["machineUserId"] for record in sent], ["UNKNOWN-1", "ESSL-1002"]
            )
            state = sync.SyncState(self.state)
            self.assertIn("unknown_student", {entry["status"] for entry in state.processed.values()})
            self.assertIn("synced", {entry["status"] for entry in state.processed.values()})

    def test_network_failure_does_not_mark_state_and_next_run_retries(self):
        write_workbook(
            self.excel, [["ESSL-1001", "Aarav", "2026-12-01", "09:02", "16:45"]]
        )
        with StubServer(mode="fail") as stub:
            code = sync.run_sync(
                self.make_args(stub.url, max_retries=0), self.logger
            )
            self.assertEqual(code, 2)
            state = sync.SyncState(self.state)
            self.assertEqual(state.processed, {})

            stub.mode = "ok"
            code = sync.run_sync(self.make_args(stub.url), self.logger)
            self.assertEqual(code, 0)
            self.assertEqual(len(sync.SyncState(self.state).processed), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
