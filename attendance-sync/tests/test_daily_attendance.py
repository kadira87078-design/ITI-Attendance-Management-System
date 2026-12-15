"""Tests for generate_daily_attendance + daily_attendance_sync (no network)."""

from __future__ import annotations

import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

from openpyxl import load_workbook

SYNC_DIR = Path(__file__).resolve().parents[1]
if str(SYNC_DIR) not in sys.path:
    sys.path.insert(0, str(SYNC_DIR))

import daily_attendance_sync as daily  # noqa: E402
import generate_daily_attendance as gen  # noqa: E402
import sync_attendance as sync  # noqa: E402

HEADERS = ["Roll Number", "Student Name", "Trade", "Batch", "Date", "In-Time", "Out-Time", "Status"]


def write_daily(path: Path, rows, headers=HEADERS, sheets=("DailyAttendance", "README")):
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.title = sheets[0]
    if "DailyAttendance" in sheets:
        ws.title = "DailyAttendance"
        ws.append(headers)
        for row in rows:
            ws.append(row)
    for extra in sheets[1:]:
        wb.create_sheet(extra)
    wb.save(path)


class FakeClient:
    """Fake identity preview + sync with backend-like duplicate semantics."""

    def __init__(self, roster=None, manual_rolls=()):
        self.roster = roster or {}  # roll -> {status: matched|unknown_student|inactive|ambiguous_student, uid}
        self.manual_rolls = set(manual_rolls)
        self.store: dict[tuple, dict] = {}  # (roll,date) -> record
        self.calls: list[str] = []
        self.fail_rolls = set()

    def preview_mapping(self, ids):
        self.calls.append("preview")
        results = []
        for machine_id in ids:
            entry = self.roster.get(machine_id)
            if entry is None:
                results.append({"machineUserId": machine_id, "status": "unknown_student"})
            elif entry.get("status") == "matched":
                results.append({"machineUserId": machine_id, "status": "matched", "studentUid": entry["uid"], "field": "rollNumber"})
            else:
                results.append({"machineUserId": machine_id, "status": entry["status"], "studentUid": entry.get("uid")})
        return {"success": True, "results": results}

    def send(self, records):
        self.calls.append("send")
        results = []
        for i, record in enumerate(records):
            key = (record["machineUserId"], record["date"])
            entry = {"index": i, "rowId": record["rowId"]}
            if record["machineUserId"] in self.fail_rolls:
                results.append({**entry, "status": "error", "reason": "simulated failure"})
            elif record["machineUserId"] in self.manual_rolls:
                results.append({**entry, "status": "manual_conflict", "reason": "preserved"})
            elif key in self.store:
                current = set(self.store[key].get("punches") or [])
                incoming = set(record.get("punches") or [])
                if current < incoming:
                    self.store[key] = record
                    results.append({**entry, "status": "updated"})
                else:
                    results.append({**entry, "status": "duplicate"})
            else:
                self.store[key] = record
                results.append({**entry, "status": "synced", "studentUid": f"uid-{record['machineUserId']}"})
        return {"success": True, "results": results}


class DailyTestCase(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tempdir.name)
        self.excel = self.root / "daily.xlsx"
        self.report = self.root / "report.xlsx"
        self.logger = sync.setup_logger(self.root / "test.log", verbose=False)
        self.client = FakeClient(
            roster={
                "ITI2024001": {"status": "matched", "uid": "demoStuA0001"},
                "ITI2024002": {"status": "matched", "uid": "demoStuB0002"},
                "ITI2024003": {"status": "matched", "uid": "demoStuC0003"},
                "ITI2099": {"status": "inactive", "uid": "demoStuInactive4"},
            },
            manual_rolls=set(),
        )
        self.roster_map = {
            "ITI2024001": {"uid": "demoStuA0001", "tradeId": "RACS", "batchId": "BATCH-1"},
            "ITI2024002": {"uid": "demoStuB0002", "tradeId": "FITS", "batchId": "BATCH-2"},
            "ITI2024003": {"uid": "demoStuC0003", "tradeId": "FITS", "batchId": "BATCH-2"},
            "ITI2099": {"uid": "demoStuInactive4", "tradeId": "RACS", "batchId": "BATCH-1"},
        }

    def tearDown(self):
        for handler in self.logger.handlers[:]:
            try:
                handler.close()
            finally:
                self.logger.removeHandler(handler)
        self.tempdir.cleanup()

    def run_execute(self, *, dry_run=True, assume_yes=False, confirm="YES", roster="default"):
        return daily.execute(
            self.excel,
            dry_run=dry_run,
            assume_yes=assume_yes,
            chunk_size=200,
            client=self.client,
            confirm_fn=lambda _p: confirm,
            logger=self.logger,
            report_path=self.report,
            roster_map=self.roster_map if roster == "default" else roster,
        )

    def report_rows(self):
        wb = load_workbook(self.report, data_only=True)
        rows = list(wb["RowResults"].iter_rows(values_only=True))
        wb.close()
        return rows


class GeneratorTests(DailyTestCase):
    def test_build_daily_workbook_format(self):
        students = [
            {"uid": "u2", "rollNumber": "ITI2024002", "name": "Diya Patel", "tradeId": "FITS", "batchId": "BATCH-2"},
            {"uid": "u1", "rollNumber": "ITI2024001", "name": "Aarav Sharma", "tradeId": "RACS", "batchId": "BATCH-1"},
        ]
        out = self.root / "DailyAttendance_2026-12-22_test.xlsx"
        gen.build_daily_workbook(students, date(2026, 12, 22), out)
        wb = load_workbook(out, data_only=True)
        self.assertEqual(wb.sheetnames, ["DailyAttendance", "README"])
        ws = wb["DailyAttendance"]
        self.assertEqual([c.value for c in ws[1]], gen.HEADERS)
        self.assertEqual(ws.max_row, 3)
        self.assertEqual(ws.freeze_panes, "A2")
        self.assertIsNotNone(ws.auto_filter.ref)
        self.assertEqual(ws["A2"].number_format, "@")
        self.assertEqual(str(ws["E2"].value.date()), "2026-12-22")
        self.assertIsNone(ws["F2"].value)
        wb.close()


class WorkbookReadingTests(DailyTestCase):
    def test_valid_rows_and_blank_skip_preserve_row_numbers(self):
        write_daily(
            self.excel,
            [
                ["ITI2024001", "Aarav Sharma", "RACS", "BATCH-1", "2026-12-22", "09:00", "17:00", None],
                [None] * 8,
                ["ITI2024002", "Diya Patel", "FITS", "BATCH-2", "2026-12-22", "09:05", None, None],
            ],
        )
        rows, warnings = daily.read_daily_workbook(self.excel)
        self.assertEqual([r["_rowNumber"] for r in rows], [2, 4])
        parsed, results = daily.parse_and_validate(rows)
        self.assertEqual(results, [])
        self.assertEqual(len(parsed), 2)

    def test_missing_column_and_missing_sheet_are_structural(self):
        write_daily(self.excel, [["x"]], headers=["Roll Number", "Student Name"], sheets=("DailyAttendance",))
        with self.assertRaises(daily.WorkbookStructureError):
            daily.read_daily_workbook(self.excel)
        write_daily(self.excel, [], sheets=("Data",))
        with self.assertRaises(daily.WorkbookStructureError):
            daily.read_daily_workbook(self.excel)

    def test_duplicate_roll_and_invalid_status(self):
        write_daily(
            self.excel,
            [
                ["ITI2024001", "Aarav Sharma", "RACS", "BATCH-1", "2026-12-22", "09:00", "17:00", None],
                ["ITI2024001", "Aarav Sharma", "RACS", "BATCH-1", "2026-12-22", "09:00", "18:00", None],
                ["ITI2024002", "Diya Patel", "FITS", "BATCH-2", "2026-12-22", "09:00", "17:00", "PLAYING"],
            ],
        )
        rows, _ = daily.read_daily_workbook(self.excel)
        parsed, results = daily.parse_and_validate(rows)
        self.assertEqual(len(parsed), 1)
        self.assertEqual([r["status"] for r in results], ["duplicate", "invalid"])

    def test_absent_with_times_and_blank_times_status_invalid(self):
        write_daily(
            self.excel,
            [
                ["ITI2024001", "Aarav Sharma", "RACS", "BATCH-1", "2026-12-22", "09:00", "17:00", "ABSENT"],
                ["ITI2024002", "Diya Patel", "FITS", "BATCH-2", "2026-12-22", None, None, None],
                ["ITI2024003", "Kabir Singh", "FITS", "BATCH-2", "2026-12-22", None, None, "ABSENT"],
            ],
        )
        rows, _ = daily.read_daily_workbook(self.excel)
        parsed, results = daily.parse_and_validate(rows)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0]["explicitStatus"], "ABSENT")
        self.assertEqual([r["status"] for r in results], ["invalid", "invalid"])

    def test_multiple_dates_rejected(self):
        write_daily(
            self.excel,
            [
                ["ITI2024001", "Aarav Sharma", "RACS", "BATCH-1", "2026-12-22", "09:00", "17:00", None],
                ["ITI2024002", "Diya Patel", "FITS", "BATCH-2", "2026-12-23", "09:00", "17:00", None],
            ],
        )
        rows, _ = daily.read_daily_workbook(self.excel)
        with self.assertRaises(daily.WorkbookStructureError):
            daily.parse_and_validate(rows)


class FlowTests(DailyTestCase):
    def filled(self):
        write_daily(
            self.excel,
            [
                ["ITI2024001", "Aarav Sharma", "RACS", "BATCH-1", "2026-12-22", "09:00", "17:00", None],
                ["ITI2024002", "Diya Patel", "FITS", "BATCH-2", "2026-12-22", "09:05", None, None],
                ["ITI2024003", "Kabir Singh", "FITS", "BATCH-2", "2026-12-22", None, None, "ABSENT"],
            ],
        )

    def test_dry_run_preview_only_no_writes(self):
        self.filled()
        code = self.run_execute(dry_run=True)
        self.assertEqual(code, 0)
        self.assertEqual(self.client.calls, ["preview"])
        self.assertEqual(self.client.store, {})
        rows = self.report_rows()
        self.assertEqual({r[3] for r in rows[1:]}, {"ready"})

    def test_trade_mismatch_flagged_before_sync(self):
        write_daily(
            self.excel,
            [["ITI2024001", "Aarav Sharma", "FITS", "BATCH-2", "2026-12-22", "09:00", "17:00", None]],
        )
        code = self.run_execute(dry_run=False, assume_yes=True)
        self.assertEqual(code, 3)
        self.assertNotIn("send", self.client.calls)
        rows = self.report_rows()
        self.assertEqual(rows[1][3], "invalid")
        self.assertIn("Trade", rows[1][4])

    def test_unknown_and_inactive_blocked_at_preview(self):
        write_daily(
            self.excel,
            [
                ["NOPE404", "Ghost", "RACS", "BATCH-1", "2026-12-22", "09:00", "17:00", None],
                ["ITI2099", "Inactive Student", "RACS", "BATCH-1", "2026-12-22", "09:00", "17:00", None],
            ],
        )
        # NOPE404 is not in roster_map either; roster check flags it invalid
        # first - use roster=None to exercise the identity-preview path.
        code = self.run_execute(dry_run=True, roster=None)
        self.assertEqual(code, 3)
        rows = self.report_rows()
        self.assertEqual({r[3] for r in rows[1:]}, {"unknown", "inactive"})
        self.assertEqual(self.client.calls, ["preview"])

    def test_cancellation_never_sends(self):
        self.filled()
        code = self.run_execute(dry_run=False, confirm="no")
        self.assertEqual(code, 0)
        self.assertNotIn("send", self.client.calls)
        self.assertEqual(self.client.store, {})

    def test_successful_sync_then_rerun_duplicates_no_writes(self):
        self.filled()
        self.assertEqual(self.run_execute(dry_run=False, assume_yes=True), 0)
        self.assertEqual(len(self.client.store), 3)
        absent = self.client.store[("ITI2024003", "2026-12-22")]
        self.assertEqual(absent["status"], "ABSENT")
        self.assertEqual(absent["punches"], [])
        self.assertIsNone(self.client.store[("ITI2024002", "2026-12-22")]["outTime"])

        self.assertEqual(self.run_execute(dry_run=False, assume_yes=True), 0)
        rows = self.report_rows()
        self.assertEqual({r[3] for r in rows[1:]}, {"duplicate"})

    def test_manual_conflict_and_partial_failure(self):
        self.client.manual_rolls = {"ITI2024001"}
        self.client.fail_rolls = {"ITI2024002"}
        self.filled()
        code = self.run_execute(dry_run=False, assume_yes=True)
        self.assertEqual(code, 3)
        rows = {r[1]: r[3] for r in self.report_rows()[1:]}
        self.assertEqual(rows["ITI2024001"], "manual_conflict")
        self.assertEqual(rows["ITI2024002"], "failed")
        self.assertEqual(rows["ITI2024003"], "synced")


class MainTests(DailyTestCase):
    def test_main_missing_credentials_returns_1_without_network(self):
        write_daily(
            self.excel,
            [["ITI2024001", "Aarav Sharma", "RACS", "BATCH-1", "2026-12-22", "09:00", "17:00", None]],
        )
        code = daily.main(
            [
                "--excel", str(self.excel), "--dry-run",
                "--device-id", "", "--log-file", str(self.root / "main.log"),
            ]
        )
        self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
