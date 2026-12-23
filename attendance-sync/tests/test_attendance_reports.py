"""Tests for generate_attendance_reports (fake backend callables, no network)."""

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

import generate_attendance_reports as reports  # noqa: E402


def make_roster():
    return [
        {"uid": "u1", "rollNumber": "R0001", "name": "Aarav Sharma", "tradeId": "RACS", "batchId": "BATCH-1", "status": "ACTIVE"},
        {"uid": "u2", "rollNumber": "R0002", "name": "Diya Patel", "tradeId": "FITS", "batchId": "BATCH-2", "status": "ACTIVE"},
        {"uid": "u3", "rollNumber": "R0003", "name": "Kabir Singh", "tradeId": "FITS", "batchId": "BATCH-2", "status": "ACTIVE"},
        {"uid": "u4", "rollNumber": "R0004", "name": "Old Student", "tradeId": "RACS", "batchId": "BATCH-1", "status": "INACTIVE"},
    ]


def make_records():
    return [
        {"id": "r1", "studentUid": "u1", "date": "2026-12-21", "status": "PRESENT", "checkInTime": "09:00:00", "checkOutTime": "17:00:00", "source": "MACHINE", "rollNumber": "R0001", "studentName": "Aarav Sharma", "tradeId": "RACS", "batchId": "BATCH-1"},
        {"id": "r2", "studentUid": "u2", "date": "2026-12-21", "status": "HALF_DAY", "checkInTime": "09:30:00", "checkOutTime": None, "source": "MACHINE"},
        {"id": "r3", "studentUid": "u3", "date": "2026-12-21", "status": "ABSENT", "checkInTime": None, "checkOutTime": None},
        {"id": "r4", "studentUid": "u4", "date": "2026-12-21", "status": "PRESENT", "checkInTime": "08:55:00", "checkOutTime": "16:55:00", "source": "MACHINE"},
        {"id": "r5", "studentUid": "u1", "date": "2026-12-01", "status": "LATE", "checkInTime": "10:00:00", "checkOutTime": "17:00:00", "source": "MANUAL"},
    ]


class FakeCall:
    def __init__(self, roster, records, holidays=None):
        self.roster = roster
        self.records = records
        self.holidays = holidays or []

    def __call__(self, name, data):
        if name == "listHolidays":
            return {"holidays": self.holidays}
        if name == "listStudents":
            page = data.get("page", 1)
            page_size = data.get("pageSize", 50)
            start = (page - 1) * page_size
            chunk = self.roster[start : start + page_size]
            return {"students": chunk, "total": len(self.roster), "page": page, "pageSize": page_size, "hasMore": start + len(chunk) < len(self.roster)}
        if name == "getAttendanceReportData":
            frm, to = data["from"], data["to"]
            return {"records": [r for r in self.records if frm <= str(r["date"])[:10] <= to]}
        if name == "getStudentAttendanceHistory":
            uid = data.get("studentUid")
            return {"studentUid": uid, "records": [r for r in self.records if r.get("studentUid") == uid]}
        if name == "getStudent":
            for s in self.roster:
                if s["uid"] == data.get("studentUid"):
                    return {**s, "phone": "12345"}
            raise reports.ExportError("Student not found.")
        raise reports.ExportError(f"unknown function {name}")


class ReportTestCase(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tempdir.name)
        self.roster = make_roster()
        self.records = make_records()
        self.call = FakeCall(self.roster, self.records)

    def tearDown(self):
        self.tempdir.cleanup()

    def sheet_map(self, wb, sheet_name):
        ws = wb[sheet_name]
        return list(ws.iter_rows(values_only=True))


class DailyReportTests(ReportTestCase):
    def test_daily_sheets_summary_and_missing(self):
        out = self.root / "daily.xlsx"
        result = reports.generate_daily(
            self.call, self.roster, date(2026, 12, 21), self.root,
            dry_run=False, today=date(2026, 12, 23),
        )
        self.assertEqual(result["records"], 4)
        self.assertEqual(result["path"], out.with_name(result["path"].name))
        wb = load_workbook(result["path"], data_only=True)
        self.assertEqual(
            wb.sheetnames,
            ["DailyAttendance", "Summary", "MissingAttendance", "TradeSummary", "BatchSummary", "README"],
        )
        daily = self.sheet_map(wb, "DailyAttendance")
        self.assertEqual(list(daily[0]), reports.DAILY_HEADERS)
        self.assertEqual(len(daily) - 1, 4)  # incl. inactive student's record
        summary = {r[0]: r[1] for r in self.sheet_map(wb, "Summary")[1:]}
        self.assertEqual(summary["Total Active Students"], 3)
        self.assertEqual(summary["Students With Attendance Records"], 3)
        self.assertEqual(summary["Records For Inactive/Unknown Students"], 1)
        self.assertEqual(summary["Present"], 2)
        self.assertEqual(summary["Absent"], 1)
        self.assertEqual(summary["Half Day"], 1)
        self.assertEqual(summary["Missing Attendance Records"], 0)  # all 3 active have records
        self.assertEqual(summary["Applicable Working Student-Days"], 3)
        self.assertEqual(summary["Present Days (active, weighted)"], 1.5)
        self.assertEqual(summary["Attendance Percentage"], 50.0)  # (1 + 0.5) / 3 active working days
        trade = {r[0]: r for r in self.sheet_map(wb, "TradeSummary")[1:]}
        self.assertEqual(trade["RACS"][1], 1)  # only active roster counted (u4 inactive excluded)
        self.assertEqual(trade["RACS"][9], 1)  # applicable working days
        self.assertEqual(trade["RACS"][10], 100.0)
        self.assertEqual(trade["FITS"][10], 25.0)  # (0.5 half day) / 2 students
        wb.close()

    def test_daily_missing_not_absent(self):
        records = [r for r in self.records if r["id"] != "r3"]  # Kabir missing on 21st
        call = FakeCall(self.roster, records)
        result = reports.generate_daily(
            call, self.roster, date(2026, 12, 21), self.root,
            dry_run=False, today=date(2026, 12, 23),
        )
        wb = load_workbook(result["path"], data_only=True)
        summary = {r[0]: r[1] for r in self.sheet_map(wb, "Summary")[1:]}
        self.assertEqual(summary["Absent"], 0)
        self.assertEqual(summary["Missing Attendance Records"], 1)
        # Missing day stays in denominator: (1 + 0.5) / 3 = 50.0%.
        self.assertEqual(summary["Attendance Percentage"], 50.0)
        missing = self.sheet_map(wb, "MissingAttendance")
        self.assertEqual(len(missing) - 1, 1)
        self.assertEqual(missing[1][1], "R0003")
        self.assertEqual(missing[1][5], "No Record")
        wb.close()

    def test_daily_global_and_trade_holiday(self):
        # 2026-12-21 (Monday): GLOBAL applies to all trades; TRADE only to RACS.
        day = date(2026, 12, 21)
        global_call = FakeCall(
            self.roster, self.records,
            holidays=[{"date": "2026-12-21", "name": "Institute holiday", "scope": "GLOBAL", "tradeIds": []}],
        )
        result = reports.generate_daily(
            global_call, self.roster, day, self.root, dry_run=False, today=date(2026, 12, 23)
        )
        wb = load_workbook(result["path"], data_only=True)
        summary = {r[0]: r[1] for r in self.sheet_map(wb, "Summary")[1:]}
        self.assertEqual(summary["Applicable Working Student-Days"], 0)
        self.assertEqual(summary["Attendance Percentage"], 0.0)
        trade = {r[0]: r for r in self.sheet_map(wb, "TradeSummary")[1:]}
        self.assertEqual(trade["RACS"][9], 0)
        self.assertEqual(trade["FITS"][9], 0)
        wb.close()

        trade_call = FakeCall(
            self.roster, self.records,
            holidays=[{"date": "2026-12-21", "name": "RACS only", "scope": "TRADE", "tradeIds": ["RACS"]}],
        )
        result = reports.generate_daily(
            trade_call, self.roster, day, self.root, dry_run=False, today=date(2026, 12, 23)
        )
        wb = load_workbook(result["path"], data_only=True)
        summary = {r[0]: r[1] for r in self.sheet_map(wb, "Summary")[1:]}
        self.assertEqual(summary["Applicable Working Student-Days"], 2)  # FITS students still working
        self.assertEqual(summary["Attendance Percentage"], 25.0)  # only u2 Half Day 0.5 / 2
        trade = {r[0]: r for r in self.sheet_map(wb, "TradeSummary")[1:]}
        self.assertEqual(trade["RACS"][9], 0)
        self.assertEqual(trade["FITS"][9], 2)
        self.assertEqual(trade["FITS"][10], 25.0)
        wb.close()

    def test_daily_dry_run_creates_no_files(self):
        out_dir = self.root / "reports"
        result = reports.generate_daily(
            self.call, self.roster, date(2026, 12, 21), out_dir,
            dry_run=True, today=date(2026, 12, 23),
        )
        self.assertIsNone(result["path"])
        self.assertEqual(result["records"], 4)
        self.assertFalse(out_dir.exists())


class MonthlyReportTests(ReportTestCase):
    def test_monthly_sheets_totals_and_percent(self):
        result = reports.generate_monthly(
            self.call, self.roster, 2026, 12, self.root,
            dry_run=False, today=date(2026, 12, 23),
        )
        self.assertEqual(result["records"], 5)
        wb = load_workbook(result["path"], data_only=True)
        self.assertEqual(
            wb.sheetnames,
            ["MonthlySummary", "StudentWiseSummary", "TradeSummary", "BatchSummary", "README"],
        )
        summary = {r[0]: r[1] for r in self.sheet_map(wb, "MonthlySummary")[1:]}
        self.assertEqual(summary["Total Attendance Records"], 5)
        self.assertEqual(summary["Present Days"], 2)
        self.assertEqual(summary["Absent Days"], 1)
        self.assertEqual(summary["Late Days"], 1)
        self.assertEqual(summary["Half Days"], 1)
        self.assertEqual(summary["Students With No Records In Month"], 0)
        self.assertEqual(summary["Applicable Working Days (all students)"], 72)  # 18 * 4 students
        self.assertEqual(summary["Attendance Percentage"], 3.5)  # 2.5 / 72 * 100
        studentwise = {r[1]: r for r in self.sheet_map(wb, "StudentWiseSummary")[1:]}
        self.assertEqual(studentwise["R0001"][6], 2)  # total records for Aarav
        self.assertEqual(studentwise["R0001"][12], 18)  # applicable working days Dec 1-23
        self.assertEqual(studentwise["R0001"][13], 5.6)  # 1 present / 18 (Late not credited)
        self.assertEqual(studentwise["R0002"][13], 2.8)  # 0.5 half day / 18
        wb.close()

    def test_monthly_trade_holiday_only_affects_that_trade(self):
        # 2026-12-21 (Monday) is a TRADE holiday for RACS only.
        call = FakeCall(
            self.roster, self.records,
            holidays=[{"date": "2026-12-21", "name": "RACS day", "scope": "TRADE", "tradeIds": ["RACS"]}],
        )
        result = reports.generate_monthly(
            call, self.roster, 2026, 12, self.root,
            dry_run=False, today=date(2026, 12, 23),
        )
        wb = load_workbook(result["path"], data_only=True)
        studentwise = {r[1]: r for r in self.sheet_map(wb, "StudentWiseSummary")[1:]}
        # RACS (Aarav + inactive u4) loses one working day -> 17; FITS stays 18.
        self.assertEqual(studentwise["R0001"][12], 17)
        self.assertEqual(studentwise["R0002"][12], 18)
        self.assertEqual(studentwise["R0003"][12], 18)
        self.assertEqual(studentwise["R0004"][12], 17)
        trade = {r[0]: r for r in self.sheet_map(wb, "TradeSummary")[1:]}
        self.assertEqual(trade["RACS"][9], 34)  # 17 * 2 RACS students
        self.assertEqual(trade["FITS"][9], 36)  # 18 * 2 FITS students
        wb.close()


class IndividualReportTests(ReportTestCase):
    def test_by_roll_with_range_and_snapshot_preservation(self):
        result = reports.generate_individual(
            self.call, self.roster, roll="r0001",
            date_from=date(2026, 12, 1), date_to=date(2026, 12, 21),
            output_dir=self.root, dry_run=False, today=date(2026, 12, 23),
        )
        self.assertEqual(result["records"], 2)
        wb = load_workbook(result["path"], data_only=True)
        self.assertEqual(wb.sheetnames, ["StudentProfile", "AttendanceHistory", "Summary", "README"])
        history = self.sheet_map(wb, "AttendanceHistory")
        self.assertEqual([str(r[0])[:10] for r in history[1:]], ["2026-12-01", "2026-12-21"])  # ascending
        self.assertEqual(history[1][9], "MANUAL")  # source preserved from record
        wb.close()

    def test_by_uid_and_date_range_excludes_outside(self):
        result = reports.generate_individual(
            self.call, self.roster, uid="u1",
            date_from=date(2026, 12, 2), date_to=date(2026, 12, 31),
            output_dir=self.root, dry_run=False, today=date(2026, 12, 23),
        )
        self.assertEqual(result["records"], 1)
        wb = load_workbook(result["path"], data_only=True)
        summary = {r[0]: r[1] for r in self.sheet_map(wb, "Summary")[1:]}
        self.assertEqual(summary["Applicable Working Days"], 17)  # Dec 2-23 elapsed
        self.assertEqual(summary["Attendance Percentage"], 5.9)  # 1 / 17
        wb.close()

    def test_zero_attendance_and_inactive_student(self):
        zero = reports.generate_individual(
            self.call, self.roster, uid="u4", output_dir=self.root, dry_run=False
        )
        # u4 (inactive) has one history record on 21st.
        self.assertEqual(zero["records"], 1)
        # A roster student with no records at all:
        roster = self.roster + [{"uid": "u9", "rollNumber": "R0009", "name": "Zero", "tradeId": "RACS", "batchId": "BATCH-1", "status": "INACTIVE"}]
        call = FakeCall(roster, self.records)
        result = reports.generate_individual(call, roster, uid="u9", output_dir=self.root, dry_run=False)
        self.assertEqual(result["records"], 0)
        wb = load_workbook(result["path"], data_only=True)
        self.assertEqual(wb["AttendanceHistory"].max_row, 1)
        wb.close()

    def test_unknown_roll_raises(self):
        with self.assertRaises(reports.ExportError):
            reports.generate_individual(
                self.call, self.roster, roll="NOPE404", output_dir=self.root, dry_run=False
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
