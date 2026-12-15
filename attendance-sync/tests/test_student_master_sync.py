"""Tests for student_master_sync (Excel import, preview, sync, reports).

The backend is faked in-process with the same per-row result contract as
previewStudentMasterSync/syncStudentMaster; no network or Firebase is used.
Live Emulator verification is done manually via the CLI (see README).
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook, load_workbook

SYNC_DIR = Path(__file__).resolve().parents[1]
if str(SYNC_DIR) not in sys.path:
    sys.path.insert(0, str(SYNC_DIR))

import sync_attendance as sync  # noqa: E402
import student_master_sync as master  # noqa: E402

HEADERS = ["Roll Number", "Student Name", "Trade", "Batch", "Status", "Device User ID", "Phone", "Student UID"]
TRADES = {"RACS", "FITS"}
BATCHES = {"BATCH-1": "RACS", "BATCH-2": "FITS"}


def write_workbook(path: Path, rows, headers=HEADERS, sheets=("StudentMaster", "README", "Reference_Trades_Batches")):
    wb = Workbook()
    ws = wb.active
    ws.title = sheets[0]
    if "StudentMaster" in sheets:
        ws.title = "StudentMaster"
        ws.append(headers)
        for row in rows:
            ws.append(row)
    for extra in sheets[1:]:
        wb.create_sheet(extra)
    wb.save(path)


class FakeMasterBackend:
    """Stateful fake of previewStudentMasterSync/syncStudentMaster."""

    def __init__(self, existing=None):
        self.students = {roll: dict(data) for roll, data in (existing or {}).items()}
        self.calls: list[str] = []
        self.fail_rolls: set[str] = set()

    def __call__(self, endpoint, rows):
        self.calls.append(endpoint)
        is_preview = endpoint.endswith("previewStudentMasterSync")
        results = []
        for i, row in enumerate(rows):
            roll = row.get("rollNumber", "")
            entry = {"index": i, "rollNumber": roll}
            if row.get("tradeId") not in TRADES or BATCHES.get(row.get("batchId")) != row.get("tradeId"):
                results.append({**entry, "status": "invalid", "reason": "Specified trade does not exist." if row.get("tradeId") not in TRADES else "Batch does not belong to the selected trade."})
                continue
            if roll in self.fail_rolls and not is_preview:
                results.append({**entry, "status": "failed", "reason": "simulated backend failure"})
                continue
            current = self.students.get(roll)
            if current is None:
                if not is_preview:
                    stored = {k: v for k, v in row.items() if not k.startswith("_")}
                    stored["uid"] = f"uid-{roll}"
                    self.students[roll] = stored
                results.append({**entry, "status": "created", "uid": f"uid-{roll}"})
                continue
            changed = [
                f for f in ("name", "tradeId", "batchId", "status", "deviceUserId", "phone")
                if row.get(f) is not None and row.get(f) != current.get(f)
            ]
            if row.get("studentUid") and row["studentUid"] != current.get("uid"):
                results.append({**entry, "status": "ambiguous", "reason": "Student UID does not match roll number student."})
                continue
            if changed:
                if not is_preview:
                    for field in changed:
                        current[field] = row[field]
                results.append({**entry, "status": "updated", "uid": current.get("uid"), "changedFields": changed})
            else:
                results.append({**entry, "status": "unchanged", "uid": current.get("uid")})
        return {"success": True, "total": len(rows), "results": results}


class MasterSyncTestCase(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tempdir.name)
        self.excel = self.root / "master.xlsx"
        self.report = self.root / "report.xlsx"
        self.logger = sync.setup_logger(self.root / "test.log", verbose=False)
        self.backend = FakeMasterBackend(
            existing={
                "ITI2024001": {
                    "uid": "demoStuA0001",
                    "name": "Aarav Sharma",
                    "tradeId": "RACS",
                    "batchId": "BATCH-1",
                    "status": "ACTIVE",
                    "deviceUserId": "ESSL-1001",
                }
            }
        )

    def tearDown(self):
        for handler in self.logger.handlers[:]:
            try:
                handler.close()
            finally:
                self.logger.removeHandler(handler)
        self.tempdir.cleanup()

    def run_execute(self, *, dry_run=True, assume_yes=False, confirm="YES"):
        return master.execute(
            self.excel,
            dry_run=dry_run,
            assume_yes=assume_yes,
            chunk_size=200,
            call_fn=self.backend,
            confirm_fn=lambda _prompt: confirm,
            logger=self.logger,
            report_path=self.report,
        )

    def report_rows(self):
        wb = load_workbook(self.report, data_only=True)
        ws = wb["RowResults"]
        rows = list(ws.iter_rows(values_only=True))
        wb.close()
        return rows


class WorkbookReadingTests(MasterSyncTestCase):
    def test_valid_import_and_blank_rows_skipped(self):
        write_workbook(
            self.excel,
            [
                ["ITI2024001", "Aarav Sharma", "RACS", "BATCH-1", "ACTIVE", "ESSL-1001", None, "demoStuA0001"],
                [None, None, None, None, None, None, None, None],
                ["ITI3001", "New Student", "FITS", "BATCH-2", None, None, "9000000000", None],
            ],
        )
        rows, warnings = master.read_master_workbook(self.excel)
        self.assertEqual(warnings, [])
        self.assertEqual([r["rowNumber"] for r in rows], [2, 4])
        payloads, invalid = master.validate_master_rows(rows)
        self.assertEqual(invalid, [])
        self.assertEqual(payloads[0]["rollNumber"], "ITI2024001")
        self.assertEqual(payloads[0]["studentUid"], "demoStuA0001")
        self.assertNotIn("status", payloads[1])  # blank status omitted

    def test_missing_required_column_is_structural_error(self):
        write_workbook(
            self.excel,
            [["ITI3001", "New Student", "RACS"]],
            headers=["Roll Number", "Student Name", "Trade"],
        )
        with self.assertRaises(master.WorkbookStructureError) as caught:
            master.read_master_workbook(self.excel)
        self.assertIn("Batch", str(caught.exception))

    def test_missing_studentmaster_sheet_is_structural_error(self):
        write_workbook(self.excel, [], sheets=("Data",))
        with self.assertRaises(master.WorkbookStructureError) as caught:
            master.read_master_workbook(self.excel)
        self.assertIn("StudentMaster", str(caught.exception))

    def test_duplicate_roll_and_uid_in_file(self):
        write_workbook(
            self.excel,
            [
                ["ITI3001", "First", "RACS", "BATCH-1", None, None, None, "uid-1"],
                ["iti3001", "Second", "RACS", "BATCH-1", None, None, None, "uid-2"],
                ["ITI3002", "Third", "RACS", "BATCH-1", None, None, None, "uid-1"],
            ],
        )
        rows, _ = master.read_master_workbook(self.excel)
        payloads, results = master.validate_master_rows(rows)
        self.assertEqual(len(payloads), 1)
        self.assertEqual([r["status"] for r in results], ["duplicate", "duplicate"])
        self.assertEqual(results[0]["rowNumber"], 3)
        self.assertEqual(results[1]["rowNumber"], 4)

    def test_invalid_status_row_is_reported_not_skipped(self):
        write_workbook(
            self.excel,
            [["ITI3001", "First", "RACS", "BATCH-1", "PLAYING", None, None, None]],
        )
        rows, _ = master.read_master_workbook(self.excel)
        payloads, results = master.validate_master_rows(rows)
        self.assertEqual(payloads, [])
        self.assertEqual(results[0]["status"], "invalid")
        self.assertIn("PLAYING", results[0]["reason"])


class FlowTests(MasterSyncTestCase):
    def test_preview_dry_run_writes_nothing(self):
        write_workbook(
            self.excel,
            [
                ["ITI2024001", "Aarav Sharma", "RACS", "BATCH-1", "ACTIVE", "ESSL-1001", None, "demoStuA0001"],
                ["ITI3001", "New Student", "FITS", "BATCH-2", None, None, None, None],
            ],
        )
        code = self.run_execute(dry_run=True)
        self.assertEqual(code, 0)
        self.assertEqual(self.backend.calls, [master.PREVIEW_ENDPOINT])
        self.assertNotIn("ITI3001", self.backend.students)
        rows = self.report_rows()
        self.assertEqual(rows[0][0], "Row")
        self.assertEqual({r[3] for r in rows[1:]}, {"unchanged", "created"})

    def test_invalid_trade_surfaces_from_preview_and_exits_3(self):
        write_workbook(
            self.excel,
            [["ITI3001", "New Student", "NOPE", "BATCH-1", None, None, None, None]],
        )
        code = self.run_execute(dry_run=True)
        self.assertEqual(code, 3)
        rows = self.report_rows()
        self.assertEqual(rows[1][3], "invalid")
        self.assertIn("trade does not exist", rows[1][4])

    def test_user_cancellation_never_calls_sync(self):
        write_workbook(
            self.excel,
            [["ITI3001", "New Student", "RACS", "BATCH-1", None, None, None, None]],
        )
        code = self.run_execute(dry_run=False, confirm="no")
        self.assertEqual(code, 0)
        self.assertEqual(self.backend.calls, [master.PREVIEW_ENDPOINT])
        self.assertNotIn("ITI3001", self.backend.students)

    def test_successful_sync_and_idempotent_rerun(self):
        write_workbook(
            self.excel,
            [
                ["ITI2024001", "Aarav Sharma", "RACS", "BATCH-1", "ACTIVE", "ESSL-1001", None, "demoStuA0001"],
                ["ITI3001", "New Student", "FITS", "BATCH-2", None, None, None, None],
            ],
        )
        self.assertEqual(self.run_execute(dry_run=False, assume_yes=True), 0)
        self.assertIn("ITI3001", self.backend.students)
        self.assertEqual(self.backend.calls, [master.PREVIEW_ENDPOINT, master.SYNC_ENDPOINT])

        # Rerun (as after a crash/lost response): everything unchanged.
        self.assertEqual(self.run_execute(dry_run=False, assume_yes=True), 0)
        rows = self.report_rows()
        self.assertEqual({r[3] for r in rows[1:]}, {"unchanged"})

    def test_partial_failure_continues_and_summarizes(self):
        self.backend.fail_rolls = {"ITI3002"}
        write_workbook(
            self.excel,
            [
                ["ITI3001", "Ok Student", "RACS", "BATCH-1", None, None, None, None],
                ["ITI3002", "Bad Student", "RACS", "BATCH-1", None, None, None, None],
            ],
        )
        code = self.run_execute(dry_run=False, assume_yes=True)
        self.assertEqual(code, 3)
        self.assertIn("ITI3001", self.backend.students)
        self.assertNotIn("ITI3002", self.backend.students)
        wb = load_workbook(self.report, data_only=True)
        summary = {r[0]: r[1] for r in wb["Summary"].iter_rows(min_row=7, values_only=True) if r[0]}
        wb.close()
        self.assertEqual(summary.get("created"), 1)
        self.assertEqual(summary.get("failed"), 1)

    def test_only_master_endpoints_are_called(self):
        write_workbook(
            self.excel,
            [["ITI3001", "New Student", "RACS", "BATCH-1", None, None, None, None]],
        )
        self.run_execute(dry_run=False, assume_yes=True)
        self.assertTrue(
            set(self.backend.calls) <= {master.PREVIEW_ENDPOINT, master.SYNC_ENDPOINT}
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
