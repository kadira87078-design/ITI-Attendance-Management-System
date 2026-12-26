"""Tests for generate_student_master (paged roster export, no network)."""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

from openpyxl import load_workbook

SYNC_DIR = Path(__file__).resolve().parents[1]
if str(SYNC_DIR) not in sys.path:
    sys.path.insert(0, str(SYNC_DIR))

import generate_student_master as gen  # noqa: E402


def make_students(count=412):
    trades = ["RACS", "FITS", "ELSR", "ITES"]
    students = []
    for i in range(count):
        students.append(
            {
                "uid": f"stu{i:04d}",
                "rollNumber": f"R{i:04d}",
                "name": f"Student {i}",
                "tradeId": trades[i % len(trades)],
                "batchId": f"BATCH-{trades[i % len(trades)]}",
                "status": "ACTIVE",
                "deviceUserId": f"DEV-{i:04d}" if i % 3 else None,
            }
        )
    return students


class FakeCall:
    """Simulates the backend callable envelope with server-side paging."""

    def __init__(self, students, trades_available=False):
        self.students = students
        self.trades_available = trades_available
        self.calls = []

    def __call__(self, name, data):
        self.calls.append((name, dict(data)))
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
                    return {**student, "phone": "9876543210"}
            raise gen.ExportError("Student not found.")
        if name in ("listTrades", "listBatches"):
            if not self.trades_available:
                raise gen.ExportError("Function not found.")
            if name == "listTrades":
                return {"trades": [{"code": "RACS", "name": "Refrigeration"}]}
            return {"batches": [{"id": "BATCH-RACS", "name": "Batch R1", "tradeId": "RACS"}]}
        raise gen.ExportError(f"unknown function {name}")


class FetchAllStudentsTests(unittest.TestCase):
    def test_fetches_every_page_without_gaps(self):
        students = make_students(412)
        fake = FakeCall(students)
        fetched = gen.fetch_all_students(fake, page_size=50)
        self.assertEqual(len(fetched), 412)
        self.assertEqual({s["rollNumber"] for s in fetched}, {s["rollNumber"] for s in students})
        pages = [c[1]["page"] for c in fake.calls if c[0] == "listStudents"]
        self.assertEqual(pages, list(range(1, 10)))

    def test_empty_roster(self):
        fake = FakeCall([])
        self.assertEqual(gen.fetch_all_students(fake, page_size=50), [])

    def test_single_page_when_backend_max_page_covers_roster(self):
        fake = FakeCall(make_students(412))
        fetched = gen.fetch_all_students(fake, page_size=500)
        self.assertEqual(len(fetched), 412)
        self.assertEqual(len([c for c in fake.calls if c[0] == "listStudents"]), 1)


class ReferenceTests(unittest.TestCase):
    def test_fallback_derives_reference_from_roster(self):
        students = make_students(8)
        trades, batches, source = gen.fetch_reference(FakeCall(students), students)
        self.assertEqual([t["code"] for t in trades], ["ELSR", "FITS", "ITES", "RACS"])
        self.assertEqual(len(batches), 4)
        self.assertIn("derived from the exported roster", source)

    def test_backend_reference_used_when_available(self):
        students = make_students(4)
        trades, batches, source = gen.fetch_reference(
            FakeCall(students, trades_available=True), students
        )
        self.assertEqual(trades[0]["name"], "Refrigeration")
        self.assertEqual(batches[0]["name"], "Batch R1")
        self.assertIn("backend API", source)


class WorkbookTests(unittest.TestCase):
    def build(self, students):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        out = Path(tmp.name) / "StudentMaster_test.xlsx"
        trades, batches, _ = gen.fetch_reference(FakeCall(students), students)
        gen.build_workbook(students, trades, batches, out)
        return load_workbook(out)

    def test_headers_count_and_formatting(self):
        wb = self.build(make_students(412))
        ws = wb["StudentMaster"]
        self.assertEqual([c.value for c in ws[1]], gen.HEADERS)
        self.assertEqual(ws.max_row, 413)
        self.assertEqual(ws.freeze_panes, "A2")
        self.assertIsNotNone(ws.auto_filter.ref)
        # First data row is student R0000 with text-formatted identifiers.
        self.assertEqual(ws["A2"].value, "R0000")
        self.assertEqual(ws["A2"].number_format, "@")
        self.assertEqual(ws["F2"].number_format, "@")
        self.assertEqual(ws["G2"].number_format, "@")
        self.assertIn("README", wb.sheetnames)
        self.assertIn("Reference_Trades_Batches", wb.sheetnames)
        ref = wb["Reference_Trades_Batches"]
        self.assertEqual(ref.max_row, 5)  # header + 4 trades
        wb.close()

    def test_missing_optional_fields_are_blank(self):
        wb = self.build([{"uid": "u1", "rollNumber": "R1", "name": "Solo"}])
        ws = wb["StudentMaster"]
        self.assertFalse(ws["E2"].value)  # Device User ID blank
        self.assertFalse(ws["F2"].value)  # Phone blank
        self.assertFalse(ws["D2"].value)  # Status blank
        self.assertEqual(ws["G2"].value, "u1")  # Student UID present
        wb.close()

    def test_empty_roster_still_writes_headers(self):
        wb = self.build([])
        ws = wb["StudentMaster"]
        self.assertEqual([c.value for c in ws[1]], gen.HEADERS)
        self.assertEqual(ws.max_row, 1)
        wb.close()


class TokenTests(unittest.TestCase):
    def test_env_token_returned_directly(self):
        token = gen.obtain_id_token("http://127.0.0.1:8081", env={"ITI_USER_TOKEN": "abc123"})
        self.assertEqual(token, "abc123")

    def test_email_sign_in_uses_emulator_identitytoolkit_path(self):
        seen = {}

        def fake_post(url, payload, headers=None):
            seen["url"] = url
            return {"idToken": "token-123"}

        original = gen._post_json
        gen._post_json = fake_post
        try:
            token = gen.obtain_id_token(
                "http://127.0.0.1:8081",
                env={"ITI_USER_EMAIL": "p@test.local", "ITI_USER_PASSWORD": "pw"},
            )
        finally:
            gen._post_json = original
        self.assertEqual(token, "token-123")
        self.assertIn("/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword", seen["url"])
        self.assertIn("127.0.0.1:9099", seen["url"])

    def test_missing_credentials_raise_clear_error(self):
        with self.assertRaises(gen.ExportError) as caught:
            gen.obtain_id_token("http://127.0.0.1:8081", env={})
        self.assertIn("ITI_USER_TOKEN", str(caught.exception))


if __name__ == "__main__":
    unittest.main(verbosity=2)
