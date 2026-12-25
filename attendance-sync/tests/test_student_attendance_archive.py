"""Focused tests for the secondary individual student Excel attendance archive."""

from __future__ import annotations

import logging
import tempfile
import unittest
from datetime import date, time
from pathlib import Path

from openpyxl import load_workbook

import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from student_attendance_archive import (  # noqa: E402
    ARCHIVE_DIR_NAME,
    ARCHIVE_HEADERS,
    archive_filename,
    is_valid_unique_id,
    update_student_archives,
    write_student_workbook,
)
from sync_attendance import (  # noqa: E402
    BackendConfig,
    SyncClient,
    SyncState,
    apply_results,
    update_archive_after_sync,
)


class FakeBackend:
    def __init__(self, students=None, histories=None, fail_history=False):
        self.students = students or []
        self.histories = histories or {}
        self.fail_history = fail_history
        self.calls = []

    def __call__(self, name, data):
        self.calls.append((name, data))
        if name == "listStudents":
            return {"students": self.students, "total": len(self.students), "hasMore": False}
        if name == "getStudentAttendanceHistory":
            if self.fail_history:
                raise RuntimeError("simulated history read failure")
            return {
                "studentUid": data["studentUid"],
                "records": self.histories.get(data["studentUid"], []),
            }
        raise AssertionError(f"unexpected backend call: {name}")


def read_rows(path: Path):
    wb = load_workbook(path)
    sheet = wb.active
    return [[cell.value for cell in row] for row in sheet.iter_rows()]


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.logger = logging.getLogger("test_archive")
        self.logger.handlers = [logging.NullHandler()]
        self.logger.propagate = False

    def tearDown(self):
        self.tmp.cleanup()

    def test_filename_format_and_invalid_characters(self):
        # 5-digit padded format is still accepted
        self.assertTrue(is_valid_unique_id("00001"))
        self.assertTrue(is_valid_unique_id("99999"))
        # "00000" is explicitly rejected
        self.assertFalse(is_valid_unique_id("00000"))
        # Sequential numeric strings are now also accepted (e.g. "1", "123", "1234")
        self.assertTrue(is_valid_unique_id("1234"))
        # Archive filename preserves the ID format as-is
        self.assertEqual(archive_filename({"name": "Rahul", "studentUniqueId": "00001"}), "Rahul00001.xlsx")
        self.assertEqual(
            archive_filename({"name": 'A/B:C*?"<>|', "studentUniqueId": "00042"}),
            "A_B_C_00042.xlsx",
        )
        # Empty ID raises ValueError
        with self.assertRaises(ValueError):
            archive_filename({"name": "Rahul", "studentUniqueId": ""})

    def test_three_columns_and_new_date_rows(self):
        path = write_student_workbook(
            self.dir / "Rahul00001.xlsx",
            {"2026-12-02": (time(9, 0, 0), time(17, 0, 0))},
        )
        rows = read_rows(path)
        self.assertEqual(rows[0], ARCHIVE_HEADERS)
        self.assertEqual(len(ARCHIVE_HEADERS), 3)
        self.assertEqual(rows[1][0].date(), date(2026, 12, 2))
        self.assertEqual(rows[1][1], time(9, 0, 0))
        self.assertEqual(rows[1][2], time(17, 0, 0))

        # New date adds a row, existing date updates without duplicates.
        write_student_workbook(
            path,
            {
                "2026-12-01": (time(8, 30, 0), None),
                "2026-12-02": (time(9, 15, 0), time(17, 30, 0)),
            },
        )
        rows = read_rows(path)
        self.assertEqual(rows[0], ARCHIVE_HEADERS)
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[1][0].date(), date(2026, 12, 1))
        self.assertEqual(rows[2][0].date(), date(2026, 12, 2))
        self.assertEqual(rows[2][1], time(9, 15, 0))
        self.assertEqual(rows[2][2], time(17, 30, 0))

    def test_all_trades_in_one_workbook_and_student_specific(self):
        students = [
            {"uid": "u1", "name": "Rahul", "studentUniqueId": "00001", "rollNumber": "1001"},
            {"uid": "u2", "name": "Rahul", "studentUniqueId": "00002", "rollNumber": "1002"},
        ]
        backend = FakeBackend(
            students=students,
            histories={
                "u1": [
                    {"date": "2026-12-01", "checkInTime": "09:00:00", "checkOutTime": "17:00:00", "studentUid": "u1", "tradeId": "ELEC"},
                    {"date": "2026-12-03", "checkInTime": "10:00:00", "checkOutTime": "18:00:00", "studentUid": "u1", "tradeId": "FITS"},
                    {"date": "2026-12-04", "checkInTime": "11:00:00", "checkOutTime": None, "studentUid": "u2"},
                ],
                "u2": [
                    {"date": "2026-12-02", "checkInTime": "08:00:00", "checkOutTime": "16:00:00", "studentUid": "u2"},
                ],
            },
        )
        count = update_student_archives(
            backend_url="http://127.0.0.1:8081",
            successful_entries=[
                {"status": "synced", "studentUid": "u1", "date": "2026-12-01", "checkInTime": "09:00:00", "checkOutTime": "17:00:00"},
                {"status": "synced", "studentUid": "u2", "date": "2026-12-02", "checkInTime": "08:00:00", "checkOutTime": "16:00:00"},
            ],
            logger=self.logger,
            call=backend,
            archive_dir=self.dir / ARCHIVE_DIR_NAME,
        )
        self.assertEqual(count, 2)
        p1 = self.dir / ARCHIVE_DIR_NAME / "Rahul00001.xlsx"
        p2 = self.dir / ARCHIVE_DIR_NAME / "Rahul00002.xlsx"
        self.assertTrue(p1.exists())
        self.assertTrue(p2.exists())
        rows1 = read_rows(p1)
        rows2 = read_rows(p2)
        self.assertEqual(rows1[0], ARCHIVE_HEADERS)
        self.assertEqual(rows2[0], ARCHIVE_HEADERS)
        self.assertEqual([row[0].date() for row in rows1[1:]], [date(2026, 12, 1), date(2026, 12, 3)])
        self.assertEqual([row[0].date() for row in rows2[1:]], [date(2026, 12, 2)])

    def test_sync_client_mode_fetches_history_and_merges(self):
        class FakeSyncClient:
            def __init__(self, fail_history=False):
                self.fail_history = fail_history

            def listStudentsUsingSync(self):
                return {
                    "students": [
                        {"uid": "u1", "name": "Rahul", "studentUniqueId": "00001", "rollNumber": "1001"}
                    ]
                }

            def getStudentAttendanceHistoryUsingSync(self, uid):
                if self.fail_history:
                    raise RuntimeError("simulated sync history failure")
                return {
                    "studentUid": uid,
                    "records": [
                        {"date": "2026-12-01", "inTime": "2026-12-01T09:00:00.000Z", "outTime": "2026-12-01T17:00:00.000Z", "status": "PRESENT", "studentUid": "u1"},
                        {"date": "2026-12-02", "inTime": None, "outTime": None, "status": "ABSENT", "studentUid": "u1"},
                    ],
                }

        target = self.dir / ARCHIVE_DIR_NAME / "Rahul00001.xlsx"
        write_student_workbook(target, {"2026-11-30": (time(8, 0, 0), time(16, 0, 0))})

        count = update_student_archives(
            backend_url="https://example.invalid",
            successful_entries=[
                {"status": "synced", "studentUid": "u1", "date": "2026-12-03", "checkInTime": "09:30:00", "checkOutTime": "17:30:00"},
                {"status": "duplicate", "studentUid": "u1", "date": "2026-12-01", "checkInTime": "09:00:00", "checkOutTime": "17:00:00"},
            ],
            logger=self.logger,
            sync_client=FakeSyncClient(),
            archive_dir=self.dir / ARCHIVE_DIR_NAME,
        )
        self.assertEqual(count, 1)
        rows = read_rows(target)
        self.assertEqual(rows[0], ARCHIVE_HEADERS)
        self.assertEqual(len(rows[0]), 3)
        self.assertEqual(
            [row[0].date() for row in rows[1:]],
            [date(2026, 11, 30), date(2026, 12, 1), date(2026, 12, 2), date(2026, 12, 3)],
        )
        # Existing workbook row preserved; duplicate date not duplicated.
        self.assertEqual(rows[1][1], time(8, 0, 0))
        self.assertEqual(rows[2][1], time(9, 0, 0))
        self.assertEqual(rows[2][2], time(17, 0, 0))
        self.assertEqual(rows[4][1], time(9, 30, 0))
        self.assertEqual(rows[4][2], time(17, 30, 0))

        # History fetch failure in sync mode: successful dates still merge
        # into the existing workbook without losing historical rows.
        count = update_student_archives(
            backend_url="https://example.invalid",
            successful_entries=[
                {"status": "synced", "studentUid": "u1", "date": "2026-12-04", "checkInTime": "10:00:00", "checkOutTime": "18:00:00"}
            ],
            logger=self.logger,
            sync_client=FakeSyncClient(fail_history=True),
            archive_dir=self.dir / ARCHIVE_DIR_NAME,
        )
        self.assertEqual(count, 1)
        rows = read_rows(target)
        self.assertEqual(
            [row[0].date() for row in rows[1:]],
            [date(2026, 11, 30), date(2026, 12, 1), date(2026, 12, 2), date(2026, 12, 3), date(2026, 12, 4)],
        )

    def test_archive_failure_never_breaks_sync(self):
        backend = FakeBackend(
            students=[{"uid": "u1", "name": "Rahul", "studentUniqueId": "00001"}],
            fail_history=True,
        )
        # update_student_archives catches per-student errors; sync workflow also
        # catches outer exceptions around its call.
        result = update_student_archives(
            backend_url="http://127.0.0.1:8081",
            successful_entries=[
                {"status": "synced", "studentUid": "u1", "date": "2026-12-01", "checkInTime": "09:00:00", "checkOutTime": "17:00:00"}
            ],
            logger=self.logger,
            call=backend,
            archive_dir=self.dir / ARCHIVE_DIR_NAME,
        )
        self.assertEqual(result, 0)

        class BoomArgs:
            backend_url = "http://127.0.0.1:8081"

        def boom(*args, **kwargs):
            raise RuntimeError("archive import failure")

        import student_attendance_archive
        original = student_attendance_archive.update_student_archives
        student_attendance_archive.update_student_archives = boom
        try:
            # Must not raise; Firestore sync already succeeded.
            update_archive_after_sync(
                [{"rowId": "r1", "date": "2026-12-01", "inTime": "09:00:00", "outTime": "17:00:00"}],
                {"results": [{"rowId": "r1", "status": "synced", "studentUid": "u1"}]},
                BoomArgs(),
                self.logger,
            )
        finally:
            student_attendance_archive.update_student_archives = original


if __name__ == "__main__":
    unittest.main()
