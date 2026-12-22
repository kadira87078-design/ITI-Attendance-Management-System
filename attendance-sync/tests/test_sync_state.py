import json
import unittest

SYNC_STATE = "C:/Users/ADMIN/Documents/ITI-Attendance-Management-System-Git/attendance-sync/sync_state.json"

# Actual legacy attendance record ids in the emulator Firestore.
ACTUAL_RECORD_IDS = {
    "aarav_sharma_ITI2024001_2026-12-02_GENERAL",
    "aarav_sharma_ITI2024001_2026-12-03",
    "aarav_sharma_ITI2024001_2026-12-04",
    "diya_patel_ITI2024002_2026-12-03",
    "kabir_singh_ITI2024003_2026-12-03",
}

# Fingerprints that must have been pruned as stale (no matching Firestore record).
STALE_FINGERPRINTS = {
    "04c99a5537784587b6805a03ae8c7bca",
    "2a06fd6557f97098ddf84d42ea346f2c",
    "8418272ff98267aa50cfba9a52d8ec09",
    "93213a7db544a141cfb15e454202f56f",
    "94c971a097cb6d1e577ccad2c1a96a6a",
    "951751e6cfebe3853b562be8990145e9",
    "a2e05ce9d337d4193f975a177289d9d5",
    "f6048408a0e9092526eb37efc6175423",
    "f9f75c195abb25087963098dbdda802b",
}


class TestSyncStateReconciliation(unittest.TestCase):
    def test_all_state_entries_reference_existing_records(self):
        with open(SYNC_STATE, encoding="utf-8") as f:
            data = json.load(f)
        for fp, entry in data["processed"].items():
            rec_id = entry.get("attendanceRecordId")
            self.assertIsNotNone(rec_id, f"entry {fp} has no attendanceRecordId")
            self.assertIn(rec_id, ACTUAL_RECORD_IDS, f"entry {fp} references missing record {rec_id}")

    def test_stale_entries_are_removed(self):
        with open(SYNC_STATE, encoding="utf-8") as f:
            data = json.load(f)
        for fp in STALE_FINGERPRINTS:
            self.assertNotIn(fp, data["processed"], f"stale entry {fp} should have been removed")


if __name__ == "__main__":
    unittest.main()
