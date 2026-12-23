"""Tests for export_student_excels (fake backend callables, no network)."""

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

import export_student_excels as exporter  # noqa: E402


def make_students(count=412):
    trades = ["RACS", "FITS"]
    students = []
    for i in range(count):
        students.append(
            {
                "uid": f"stu{i:04d}",
                "rollNumber": f"R{i:04d}",
                "name": f"Student {i}",
                "tradeId": trades[i % 2],
                "batchId": f"BATCH-{trades[i % 2]}",
                "status": "ACTIVE",
                "deviceUserId": None,
                "phone": f"900000{i:04d}",
            }
        )
    return students


class FakeCall:
    def __init__(self, students, histories=None, fail_uids=(), holidays=None):
        self.students = students
        self.histories = histories or {}
        self.fail_uids = set(fail_uids)
        self.holidays = holidays or []
        self.calls = []

    def __call__(self, name, data):
        self.calls.append(name)
        if name == "listHolidays":
            return {"holidays": self.holidays}
        if name == "listStudents":
            page = data.get("page", 1)
            page_size = data.get("pageSize", 50)
            start = (page - 1) * page_size
            chunk = self.students[start : start + page_size]
            return {
                "students": chunk,
                "total": len(self.students),
                "page": page,
                "pageSize": page_size,
                "hasMore": start + len(chunk) < len(self.students),
            }
        if name == "getStudent":
            for student in self.students:
                if student["uid"] == data.get("studentUid"):
                    return student
            raise exporter.ExportError("Student not found.")
        if name == "getStudentAttendanceHistory":
            uid = data.get("studentUid")
            if uid in self.fail_uids:
                raise exporter.ExportError("simulated history failure")
            return {"studentUid": uid, "records": list(self.histories.get(uid, []))}
        raise exporter.ExportError(f"unknown function {name}")


class WorkbookTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tempdir.name)

    def tearDown(self):
        self.tempdir.cleanup()

    def build(self, student, records):
        out = self.root / exporter.student_filename(student)
        exporter.build_student_workbook(student, records, out)
        return load_workbook(out, data_only=True)

    def test_profile_history_and_summary_sheets(self):
        student = {
            "uid": "u1", "rollNumber": "R0001", "name": "Aarav Sharma",
            "tradeId": "RACS", "batchId": "BATCH-1", "status": "ACTIVE", "phone": "12345",
        }
        records = [
            {"id": "b", "studentUid": "u1", "date": "2026-12-02", "status": "PRESENT",
             "checkInTime": "09:00:00", "checkOutTime": "17:00:00", "source": "MACHINE",
             "rollNumber": "R0001", "studentName": "Aarav Sharma", "tradeId": "RACS", "batchId": "BATCH-1"},
            {"id": "a", "studentUid": "u1", "date": "2026-12-01", "status": "HALF_DAY",
             "checkInTime": "09:30:00", "checkOutTime": None, "source": "MACHINE"},
            {"id": "c", "studentUid": "u1", "date": "2026-12-03", "status": "ABSENT",
             "checkInTime": None, "checkOutTime": None},
        ]
        wb = self.build(student, records)
        self.assertEqual(wb.sheetnames, ["StudentProfile", "AttendanceHistory", "Summary"])

        profile = wb["StudentProfile"]
        profile_map = {r[0].value: r[1].value for r in profile.iter_rows(min_row=2, max_col=2)}
        self.assertEqual(profile_map["Student UID"], "u1")
        self.assertEqual(profile_map["Roll Number"], "R0001")
        self.assertEqual(profile_map["Trade"], "RACS")

        history = wb["AttendanceHistory"]
        self.assertEqual(history.freeze_panes, "A2")
        self.assertIsNotNone(history.auto_filter.ref)
        dates = [str(history.cell(row=r, column=1).value)[:10] for r in range(2, 5)]
        self.assertEqual(dates, ["2026-12-01", "2026-12-02", "2026-12-03"])  # ascending
        self.assertEqual(history.cell(row=2, column=2).value, "Tuesday")
        self.assertIsNone(history.cell(row=2, column=8).value)  # missing out stays blank
        self.assertEqual(history.cell(row=3, column=10).value, "MACHINE")

        summary = {r[0].value: r[1].value for r in wb["Summary"].iter_rows(min_row=2, max_col=2)}
        self.assertEqual(summary["Total Attendance Days"], 3)
        self.assertEqual(summary["Present Days"], 1)
        self.assertEqual(summary["Half Days"], 1)
        self.assertEqual(summary["Absent Days"], 1)
        self.assertEqual(summary["Attendance Percentage"], 50.0)  # (1 + 0.5) / 3
        self.assertEqual(str(summary["First Attendance Date"])[:10], "2026-12-01")
        self.assertEqual(str(summary["Last Attendance Date"])[:10], "2026-12-03")
        wb.close()

    def test_zero_attendance_student(self):
        student = {"uid": "u0", "rollNumber": "R0000", "name": "New Joiner", "tradeId": "FITS", "batchId": "BATCH-2", "status": "ACTIVE"}
        wb = self.build(student, [])
        history = wb["AttendanceHistory"]
        self.assertEqual(history.max_row, 1)
        summary = {r[0].value: r[1].value for r in wb["Summary"].iter_rows(min_row=2, max_col=2)}
        self.assertEqual(summary["Total Attendance Days"], 0)
        self.assertEqual(summary["Attendance Percentage"], 0.0)
        self.assertIsNone(summary["First Attendance Date"])
        wb.close()

    def test_filename_sanitization(self):
        name = exporter.student_filename({"rollNumber": "R/1:2", "name": 'A/B: C*D? "E" <F> |G\\H'})
        self.assertNotRegex(name, r'[\\/:*?"<>|]')
        self.assertTrue(name.endswith(".xlsx"))
        long_name = exporter.student_filename({"rollNumber": "R1", "name": "X" * 300})
        self.assertLessEqual(len(long_name), 125)


class ExportFlowTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tempdir.name)
        self.out = self.root / "exports"

    def tearDown(self):
        self.tempdir.cleanup()

    def test_pagination_400_plus_and_separate_files(self):
        students = make_students(412)
        fake = FakeCall(students)
        # Force small pages through fetch_all_students default (500) by
        # slicing in the fake is capped at requested pageSize; emulate the
        # backend default-50 behaviour by checking total retrieval anyway.
        result = exporter.execute_export(call=fake, output_dir=self.out)
        self.assertEqual(result["students"], 412)
        self.assertEqual(result["failed"], 0)
        files = list(self.out.glob("Student_*.xlsx"))
        self.assertEqual(len(files), 412)
        self.assertTrue((self.out / "export_summary.xlsx").exists())

    def test_single_by_roll_and_uid(self):
        students = make_students(3)
        by_roll = exporter.execute_export(call=FakeCall(students), output_dir=self.out, roll="r0001")
        self.assertEqual(by_roll["students"], 1)
        by_uid = exporter.execute_export(call=FakeCall(students), output_dir=self.out, uid="stu0002")
        self.assertEqual(by_uid["students"], 1)
        rows = by_uid["rows"]
        self.assertEqual(rows[0]["rollNumber"], "R0002")

    def test_inactive_excluded_by_default_included_on_flag(self):
        students = make_students(2) + [
            {"uid": "off1", "rollNumber": "R9000", "name": "Left Student", "tradeId": "RACS", "batchId": "BATCH-RACS", "status": "INACTIVE"}
        ]
        active_only = exporter.execute_export(call=FakeCall(students), output_dir=self.out / "a")
        self.assertEqual(active_only["students"], 2)
        with_inactive = exporter.execute_export(
            call=FakeCall(students), output_dir=self.out / "b", include_inactive=True
        )
        self.assertEqual(with_inactive["students"], 3)

    def test_dry_run_creates_no_files(self):
        students = make_students(3)
        fake = FakeCall(students)
        result = exporter.execute_export(call=fake, output_dir=self.out, dry_run=True)
        self.assertEqual(result["succeeded"], 3)
        self.assertFalse(self.out.exists())

    def test_failed_student_does_not_stop_others(self):
        students = make_students(3)
        fake = FakeCall(students, fail_uids={"stu0001"})
        result = exporter.execute_export(call=fake, output_dir=self.out)
        self.assertEqual(result["failed"], 1)
        self.assertEqual(result["succeeded"], 2)
        failed = [r for r in result["rows"] if r["result"] == "failed"]
        self.assertEqual(failed[0]["rollNumber"], "R0001")
        self.assertIn("simulated", failed[0]["errorReason"])

    def test_rerun_regenerates_without_duplicate_rows(self):
        students = make_students(1)
        history = {
            "stu0000": [
                {"id": "x1", "studentUid": "stu0000", "date": "2026-12-01", "status": "PRESENT",
                 "checkInTime": "09:00:00", "checkOutTime": "17:00:00", "source": "MACHINE"},
                {"id": "x2", "studentUid": "stu0000", "date": "2026-12-02", "status": "ABSENT",
                 "checkInTime": None, "checkOutTime": None},
            ]
        }
        exporter.execute_export(call=FakeCall(students, histories=history), output_dir=self.out)
        target = self.out / exporter.student_filename(students[0])
        first = load_workbook(target, data_only=True)["AttendanceHistory"].max_row
        exporter.execute_export(call=FakeCall(students, histories=history), output_dir=self.out)
        wb = load_workbook(target, data_only=True)
        self.assertEqual(wb["AttendanceHistory"].max_row, first)
        wb.close()

    def test_mismatched_records_excluded(self):
        students = make_students(1)
        history = {
            "stu0000": [
                {"id": "ok", "studentUid": "stu0000", "date": "2026-12-01", "status": "PRESENT"},
                {"id": "bad", "studentUid": "someone-else", "date": "2026-12-02", "status": "PRESENT"},
            ]
        }
        result = exporter.execute_export(call=FakeCall(students, histories=history), output_dir=self.out)
        self.assertEqual(result["rows"][0]["recordCount"], 1)
        self.assertIn("Excluded 1", result["rows"][0]["errorReason"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
