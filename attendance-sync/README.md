# eSSL Excel Attendance Sync (Phase 3)

This folder contains the local-college-PC sync program for the ITI Attendance
Management System. It implements Phases 1, 2 and 3 of the eSSL biometric
integration:

> **Phase 3 compatibility is synthetic.** No confirmed real eSSL export
> workbook was available for this work. The configurable adapter, layouts,
> aliases and direction handling below were designed and tested against
> clearly labelled **synthetic** workbook formats only. Do not read this as
> verified compatibility with any real machine export; test against a real
> exported file before relying on it in production.

```
eSSL machine -> Excel export -> attendance-sync (this program)
             -> POST /call/syncAttendance -> backend -> Firebase Firestore
             -> existing student dashboard / reports
```

It does **not** connect to the machine directly and does not run in the cloud.
It watches the Excel file the college exports, aggregates every punch for a
student/day/subject into one attendance record, and forwards only new or
changed records to the existing backend.

---

## 1. What the existing system already provides

The integration reuses the current attendance model instead of inventing one:

| Concern | Existing implementation reused |
|---|---|
| Attendance collection | `attendance_records` |
| Document id | `<studentUid>_<date>_<subjectId or GENERAL>` |
| Statuses | `PRESENT`, `ABSENT`, `LATE`, `HALF_DAY` |
| Machine source | `source: "MACHINE"`, `markedBy: "device:<id>"` |
| Student identity | `students/{uid}` with unique `rollNumber` and optional `deviceUserId` |
| Student account | `users/{uid}` with role `STUDENT` (not used for matching) |
| Duplicate rule | one record per student/date (deterministic `{studentUid}_{date}` id) |
| Device auth | `device_registrations` + SHA-256 key hash |

### Phase 2 schema additions (additive only)

Attendance documents written by this sync now also contain:

| Field | Type | Meaning |
|---|---|---|
| `punches` | `string[]` | Every distinct punch for that student/date/subject, sorted `HH:MM:SS` |
| `punchCount` | `number` | Number of entries in `punches` |
| `punchDirections` | `object` (Phase 3, optional) | Explicit IN/OUT per punch, keyed by `HH:MM:SS`; present only when the export supplied a direction. Older records have no such field |

`checkInTime` remains the earliest punch and `checkOutTime` the latest punch
(and is `null` when only one punch exists). No existing field changed type, no
document id changed, no Firestore rule changed, and no migration is required:
older records simply have no `punches` field. The frontend ignores the two new
fields, so dashboards/reports keep working.

When a later workbook contains **additional** punches for the same
student/date/subject, the backend updates the existing record if and only if it
was created by this ingestion path (`source: "MACHINE"`, `ingestion:
"EXCEL_SYNC"`). Manual, principal/teacher, RFID and other machine records are
never modified.

---

## 2. Multi-punch processing

An eSSL export may contain one row per finger punch, or one row per day with
In/Out columns, or a mixture. Both layouts are supported.

For every `(machineUserId, attendanceDate, subjectId)` group:

1. Every non-empty In Time and Out Time cell counts as one raw punch.
2. Repeated timestamps are de-duplicated.
3. The earliest punch becomes `checkInTime`.
4. The latest punch becomes `checkOutTime`, **only if at least two distinct
   punches exist**. A single punch is never copied into both fields.
5. Missing times are never invented: a one-punch day is stored with
   `checkOutTime: null`; an `ABSENT` row is stored with no punches.
6. All punches are preserved in `punches`/`punchCount`.

Examples:

| Worksheet rows for one student/day | Stored result |
|---|---|
| `09:02 in` | In `09:02`, Out `null`, 1 punch |
| `16:45 out` only (one row) | In `16:45`, Out `null`, 1 punch (see limitation) |
| `09:02 in` + `16:45 out` | In `09:02`, Out `16:45`, 2 punches |
| `09:01 in`, `12:30 out`, `13:10 in`, `17:05 out` | In `09:01`, Out `17:05`, 4 punches |
| Same `09:02` exported twice | One `09:02` punch |
| Status `ABSENT`, no times | Status `ABSENT`, no punches |

Status handling: an explicit `Status` column wins; otherwise a group with
punches is `PRESENT`. Conflicting explicit statuses are logged and resolved
deterministically (first explicit non-ABSENT status). An `ABSENT` row is
ignored with a warning if real punches exist for that student/day.

Late punches: because the fingerprint includes the punch list, adding a punch
to a later export creates a new fingerprint and sends the superset. The backend
updates the same document (no second record). Older/smaller punch sets are
treated as duplicates and never downgrade an existing record.

---

## 2A. Phase 3: export-format adapter, mapping report and direction

### What is simulated vs verified

| Item | Status |
|---|---|
| Default daily layout (`sample_attendance.xlsx`) | Simulated (Phase 1 dummy); re-verified end-to-end on the emulator |
| One-row-per-punch layout (`sample_punches.xlsx`) | Simulated (Phase 2 dummy) |
| `Punch Time` + `Direction` layout | **Synthetic Phase 3 sample** (`generate_sample_excel.py --layout punches-direction`); tested in unit tests and on the emulator |
| Combined `Punch Date Time` + `Direction`, alternate aliases (`Employee Code`) | **Synthetic** (`--layout datetime-direction`); unit-tested |
| Title/blank/repeated-header rows | **Synthetic** (`--layout title-rows`); unit-tested and synced on the emulator |
| Custom aliases via `--layout-file` (`Badge No`/`Day`/`Moment`/`Kind`) | **Synthetic** (`sample_layout.json`); unit-tested and synced on the emulator |
| Any real eSSL machine export | **Not available and not verified** |

### Supported row shapes

The adapter picks the shape from the headers present; a workbook needs a
machine-id column plus a date source and a time source (or an explicit
`Status`):

| Shape | Required columns (aliases in next table) | Behaviour |
|---|---|---|
| Daily In/Out | `attendance date`, `in time` and/or `out time` | Each non-empty cell is a punch |
| One row per punch | `attendance date`, `punch time` | Each row contributes one punch |
| Combined date+time | `punch datetime` (date derived from the cell) | Each row contributes one punch |
| Optional direction | any single-timestamp shape + `direction` | Direction preserved per punch (see below) |

An out-only daily workbook is accepted (the one punch is stored as the
earliest punch; no check-out is invented). If both `attendance date` and
`punch datetime` are present they must agree, otherwise the row is invalid.

### Header matching and discovery

Headers are matched case-insensitively after punctuation is collapsed to
spaces (so `Machine-User_ID` behaves like `Machine User ID`). Defaults:

| Canonical column | Default aliases (normalized) |
|---|---|
| `machine user id` | machine user id, machine userid, machine id, machine no, machine number, machine user, user id, userid, user no, employee code, emp code, employee id, emp id, card no, card number, student id, enrollment no, enrolment no, roll no, roll number |
| `student name` | student name, name, student, employee name, emp name |
| `attendance date` | attendance date, date, punch date, attendance dt, att date, log date, attendance day, date of attendance |
| `in time` | in time, intime, check in, check in time, punch in, first in, in |
| `out time` | out time, outtime, check out, check out time, punch out, last out, out |
| `punch time` | punch time, punchtime, time, punch, log time, machine time, attendance time |
| `punch datetime` | punch datetime, punch date time, date time, datetime, timestamp, punch timestamp, attendance datetime, log datetime, punch dt |
| `direction` | direction, punch direction, punch type, in out, in/out, entry exit, entry/exit, io, i/o |
| `status` | status, attendance status |
| `subject id` | subject id, subject, subject code |

Header discovery scans the first `headerScanRows` rows (default 20, max 200)
for the first row satisfying the requirements, so title/metadata rows before
the header are tolerated. Blank rows and repeated header rows inside the data
are skipped (repeated headers are logged). Two columns resolving to the same
canonical column is a workbook error. If no usable header is found the error
names the expected columns and points at `--layout-file`.

Only the **active worksheet** of an `.xlsx` workbook is read.

### Custom layout file (`--layout-file`, `ITI_SYNC_LAYOUT_FILE`)

JSON adds aliases on top of the defaults (see `sample_layout.json`):

```json
{
  "headerScanRows": 20,
  "aliases": {
    "machine user id": ["Badge No"],
    "attendance date": ["Day"],
    "punch time": ["Moment"],
    "direction": ["Kind"]
  }
}
```

- Keys must be canonical column names; values are a string or list of strings.
- An alias already assigned to a different column, an unknown column name, a
  blank alias or `headerScanRows` outside 1–200 is a clear configuration error.
- `"replaceAliases": true` drops all defaults first (strict mode), so headers
  not listed in the file no longer resolve.
- `machine user id` is always required.

### Date and time formats

Excel values and text are both accepted. Accepted text dates: `YYYY-MM-DD`,
`DD-MM-YYYY`, `DD/MM/YYYY`, `YYYY/MM/DD`, `DD.MM.YYYY`, `YYYYMMDD`,
`DD-Mon-YYYY`/`DD Mon YYYY`/`Mon DD, YYYY`, and ISO date-times (the date part
is taken as written; no timezone conversion is applied). Excel serial
date/date-time numbers (epoch 1899-12-30) and `date`/`datetime` cells are
accepted. Accepted times: `HH:MM[:SS]` (seconds preserved), dotted `HH.MM[.SS]`,
12-hour AM/PM, Excel `time` cells and fractional-day Excel times.

Unsupported or ambiguous, deliberately:

- Numeric slash/dash dates are read **day-first** (Indian convention). A US
  `MM/DD/YYYY` export is not detected — `01/02/2026` means 1 Feb 2026. Two-digit
  years are not accepted.
- Times beyond 24h, invalid calendar dates and unparseable text are row errors
  with the offending value quoted; other rows still sync.
- Punch direction is never inferred from numeric codes (`1`/`0` mean different
  things on different devices) — see below.
- Legacy `.xls`, password-protected workbooks and multi-sheet workbooks beyond
  the active sheet are not supported (a clear workbook error is raised).

Machine user IDs must match `^[A-Za-z0-9._@/:#-]{1,128}$` (note `/` is allowed);
anything else is a row error. Original punch clock values are preserved,
canonicalized only to zero-padded `HH:MM:SS`.

### Student mapping and the mapping report

Mapping uses only these fields, in this order, and never the student name:

1. `students.deviceUserId` exactly equal to the machine user id;
2. `students.rollNumber` exactly equal to the uppercased machine user id
   (roll numbers are stored uppercased).

Both fields are checked. If they resolve to **different** students the id is
`ambiguous_student` (the same class as duplicate `deviceUserId` or duplicate
`rollNumber` values) instead of silently preferring one field. Unknown ids are
`unknown_student`; a resolved student whose `status` is not `ACTIVE` is
`inactive_student`. Student records are never created or modified by matching.

Preview every id in a workbook before a first real sync (read-only; limited to
1000 ids per call; requires the usual sync-device credentials):

```powershell
python sync_attendance.py --excel <workbook> --mapping-report mapping-report.json
python sync_attendance.py --excel <workbook> --mapping-report -   # JSON to stdout
```

The report lists each distinct machine id with its workbook rows and a status
(`matched` with `field: deviceUserId|rollNumber`, `unmatched`, `ambiguous`,
`inactive`, `invalid`), a `summary`, and any rows that had no machine id.
Exit code is `0` only when everything matched; `3` when any id is unmatched,
ambiguous, inactive or invalid, or a row has no id; `4` on an authentication
rejection; `2` on a transient failure. No attendance, state or student data is
ever changed by a report (backend: `POST /call/previewSyncMapping`, same
resolution rules as a real sync).

### Punch direction (explicit IN/OUT only)

Direction is used **only** when the workbook has a direction column next to a
single timestamp (`Punch Time` or `Punch Date Time`). Accepted tokens
(case-insensitive): IN — `in, i, in time, punch in, check in, checkin, entry,
entry in`; OUT — `out, o, out time, punch out, check out, checkout, exit,
entry out`. Anything else (including `1`/`0`) is a row error, never a guess.

- Directions are preserved on the record as `punchDirections`
  (`{"09:01:30": "IN", ...}`) and included in the sync fingerprint; records
  without directions keep their Phase 1/2 fingerprints.
- Partial direction coverage is allowed: punches without a direction simply
  have no entry. If the same punch is exported once as IN and once as OUT, the
  conflicting direction is dropped for that punch and logged.
- Sequence validation only logs warnings (does not start with IN / does not end
  with OUT). The stored `checkInTime`/`checkOutTime` remain the earliest/latest
  punches — the existing schema — even for an anomalous sequence; the supplied
  direction is preserved as-is alongside.
- With In/Out columns present, a direction column is ignored with a warning
  (the columns already define direction).
- The backend validates the map (keys must be punches of the record, values
  IN/OUT, none on ABSENT records) and stores it on create, on a punch-superset
  update, and on a direction-only update (identical punches, new directions).
  A later superset upload made **without** directions does not clear
  previously stored `punchDirections` — treat that field as "direction was
  supplied at some point", not as a complete current map.
- Without a direction column nothing changes versus Phase 2: earliest punch is
  the check-in, latest is the check-out, and no IN/OUT is invented.
- No automatic `LATE`/`HALF_DAY`/`ABSENT` derivation is introduced. Statuses
  come from an explicit `Status` column or the Phase 1/2 rules (`PRESENT` when
  a punch exists, `ABSENT` only for an explicit ABSENT row), pending the
  college confirming shift timings and policies.

---

## 3. Security model

- The Python program holds **no Firebase service-account credentials**. It never
  talks to Firestore directly.
- It authenticates to the backend with a dedicated per-PC sync key sent in
  `X-Sync-Device-Id` and `X-Sync-Key`.
- Firestore stores only the SHA-256 hash of that key in
  `device_registrations/{deviceId}.deviceKeyHash`. The raw key is never stored
  server-side and never written to logs.
- The device document must have `purpose: "EXCEL_SYNC"` and `isActive: true`.
- The key is compared in constant time.
- Production must use the HTTPS backend URL; the key travels in a request
  header, never in the URL or query string.
- Missing/invalid credentials return `401`; a deactivated or wrong-purpose
  device returns `403`.
- Student matching uses only a unique `deviceUserId` or `rollNumber`, **never
  the student name**.
- Existing manual/teacher attendance is never overwritten.
- No Firebase production data is touched by the tests.

### Generated key

```powershell
python attendance-sync/sync_attendance.py --generate-device-key
```

Store `ITI_SYNC_KEY` only in `attendance-sync/.env` (gitignored) or a
machine-level environment variable. Put the printed `deviceKeyHash` into the
Firestore device document. Do not commit the key.

### Registering the sync PC (requires an administrator)

```
device_registrations/{deviceId}
  name:          "College Attendance PC"
  isActive:      true
  purpose:       "EXCEL_SYNC"
  deviceKeyHash: "<sha256 of the sync key>"
```

This is a production data change and is intentionally not automated. For local
testing, the emulator seed script creates one
(`backend/server/tests/seed-sync-emulator.js`).

---

## 4. Setup

```powershell
cd attendance-sync
python -m pip install -r requirements.txt
Copy-Item .env.example .env
# edit .env with the real ITI_SYNC_DEVICE_ID and ITI_SYNC_KEY
```

Sample workbooks are included and can be regenerated:

```powershell
python generate_sample_excel.py            # sample_attendance.xlsx (one row/day)
python generate_sample_excel.py --punches  # sample_punches.xlsx (one row/punch)

# Phase 3 synthetic layouts (not real-machine formats):
python generate_sample_excel.py --layout punches-direction   # Punch Time + Direction
python generate_sample_excel.py --layout datetime-direction  # Punch Date Time + Direction
python generate_sample_excel.py --layout title-rows          # title/blank/repeated headers
```

Both contain dummy data for students matched by `deviceUserId`
(`ESSL-1001`, `ESSL-1002`) and by the unique roll-number fallback
(`ITI2024003`). Create those students in the target environment before a real
sync; the local emulator seed creates them.

The punch sample deliberately includes:

- four punches for `ESSL-1001` (In `09:01`, Out `17:05`),
- two punches for `ESSL-1002`,
- one punch for `ITI2024003` (In `09:00`, no invented Out).

### Student Master export (read-only)

`generate_student_master.py` exports the current roster from the backend
into a timestamped workbook under `student_master_exports/` (sheets:
`StudentMaster`, `README`, `Reference_Trades_Batches`). It authenticates as
a signed-in user — set `ITI_USER_TOKEN`, or `ITI_USER_EMAIL` +
`ITI_USER_PASSWORD` (PRINCIPAL for the full roster) in `.env`/environment;
credentials are never printed. It pages through `listStudents` until
complete and never writes to Firestore:

```powershell
python generate_student_master.py
```

### Daily Attendance Excel sync (Excel → Firestore)

`generate_daily_attendance.py` creates a blank daily template from the
live roster (`daily_attendance_exports/DailyAttendance_<date>_<timestamp>.xlsx`,
sheets `DailyAttendance` + `README`; one row per student with Date filled,
In-Time/Out-Time/Status blank). Fill the times/status, then import with
`daily_attendance_sync.py`, which validates rows, previews student identity
via `previewStudentMapping` (and Trade/Batch against the roster when
principal credentials are configured), shows a summary, asks for `YES`
confirmation, and syncs via the existing `syncAttendance` endpoint:

```powershell
cd attendance-sync
python generate_daily_attendance.py --date 2026-12-22

# Dry-run: validate + identity preview only, zero writes, writes a report.
python daily_attendance_sync.py --excel daily_attendance_exports\DailyAttendance_2026-12-22_YYYY-MM-DD_HHMMSS.xlsx --dry-run

# Live sync (asks for YES; --yes skips the prompt):
python daily_attendance_sync.py --excel daily_attendance_exports\DailyAttendance_2026-12-22_YYYY-MM-DD_HHMMSS.xlsx
```

- Attendance is stored once per student per day; rerunning is safe
  (backend returns `duplicate` for already-synced punch sets).
- A row with neither times nor Status is invalid; `ABSENT` rows must have
  no times; blank Status with times derives `PRESENT`.
- Reports (Summary + RowResults) are written to
  `daily_attendance_reports/` by default (`--report` to override).
- Exit codes: `0` clean/cancelled, `1` workbook/config error, `2` transient
  backend failure, `3` row issues, `4` authentication rejected.

### Individual Student Excel exports (Firestore → Excel, read-only)

`export_student_excels.py` generates one workbook per student under
`individual_student_exports/` (`Student_<RollNumber>_<StudentName>.xlsx`,
sheets: `StudentProfile`, `AttendanceHistory` sorted by date, `Summary`),
plus an `export_summary.xlsx` index. Re-exporting regenerates files from
fresh Firestore data (no appended/duplicate rows) and never writes to
Firestore. Attendance percentage = `(Present + 0.5 × Half Day) / Applicable
Working Days × 100` where Applicable Working Days are the elapsed scheduled
working days in the record range (Sundays and 1st/3rd Saturdays excluded)
minus applicable holidays (GLOBAL plus the student's TRADE holidays). Late is
not credited as a present day, missing days stay in the denominator as zero
present days (never ABSENT), and future days are not counted. `listHolidays`
is read from the backend; exports never write to Firestore.

```powershell
cd attendance-sync
python export_student_excels.py --all                          # active students
python export_student_excels.py --all --include-inactive       # incl. INACTIVE/SUSPENDED
python export_student_excels.py --roll ITI2024001              # one student by roll number
python export_student_excels.py --uid demoStuA0001             # one student by Student UID
python export_student_excels.py --all --dry-run                # plan only, creates no files
```

Authentication uses the same signed-in PRINCIPAL user as the Student
Master export (`ITI_USER_TOKEN`, or `ITI_USER_EMAIL`/`ITI_USER_PASSWORD`);
the backend `listStudents` + `getStudentAttendanceHistory` callables
enforce role/trade scope server-side.

### Student Master Excel sync (Excel → Firestore)

`student_master_sync.py` imports a generated StudentMaster workbook back
into Firestore via the dedicated `STUDENT_MASTER_SYNC` device purpose
(register a separate device document, e.g. `master-pc-demo`, for this —
attendance devices are rejected). Attendance records are never touched,
students missing from the workbook are never deactivated/deleted, and
rows are matched **only** by Roll Number (never by name).

Workflow — preview first, then confirm, then sync:

```powershell
cd attendance-sync
# 1) Dry-run: validate + backend preview only, zero Firestore writes.
python student_master_sync.py --excel student_master_exports\StudentMaster_YYYY-MM-DD_HHMMSS.xlsx --dry-run --device-id master-pc-demo

# 2) Live sync: shows the preview, then asks you to type YES.
python student_master_sync.py --excel student_master_exports\StudentMaster_YYYY-MM-DD_HHMMSS.xlsx --device-id master-pc-demo

# Non-interactive equivalent: add --yes instead of typing YES.
```

- Credentials come from `.env` (`ITI_BACKEND_URL`, `ITI_SYNC_DEVICE_ID`,
  `ITI_SYNC_KEY`) or `--device-id`/`--key` flags; values are never printed.
- Records are sent in chunks of at most 200 (backend limit); there are no
  blind automatic retries — a transport failure stops the run (exit 2) and
  rerunning is safe because the backend matches by roll number.
- Every run writes an Excel report to `student_master_reports/` with a
  `Summary` sheet (created/updated/unchanged/duplicate/invalid/ambiguous/
  failed) and `RowResults` (row, roll number, name, result, reason, UID).
- Exit codes: `0` clean or cancelled, `1` workbook/config error,
  `2` transient backend failure, `3` row issues present, `4` auth rejected.

---

## 5. Running

Always start with a dry run:

```powershell
python sync_attendance.py --dry-run --excel sample_punches.xlsx
```

Send new/changed groups once:

```powershell
python sync_attendance.py --excel sample_punches.xlsx
```

Keep watching the workbook:

```powershell
python sync_attendance.py --excel attendance.xlsx --watch --interval 30
```

Useful flags:

| Flag | Purpose |
|---|---|
| `--excel PATH` | Workbook to read (default `sample_attendance.xlsx`) |
| `--layout-file PATH` | JSON column aliases / header settings (Phase 3; or `ITI_SYNC_LAYOUT_FILE`) |
| `--mapping-report PATH` | Read-only machine-id mapping report (JSON; `-` = stdout), then exit (Phase 3) |
| `--dry-run` | Validate/aggregate/print only; no HTTP request, no state change |
| `--watch` | Poll the file and sync whenever it changes |
| `--interval N` | Poll interval in seconds (default 30) |
| `--retry-skipped` | Re-attempt groups previously rejected as invalid/unknown/inactive |
| `--fail-on-rejected` | Exit `3` if any row is invalid or rejected |
| `--verbose` | Debug logging on the console |
| `--state-file PATH` | Override `sync_state.json` |
| `--backend-url URL` | Override the backend URL |
| `--device-id ID` / `--key KEY` | Override the `.env` credentials |

Exit codes:

| Code | Meaning |
|---|---|
| `0` | Success (including duplicate/manual-conflict rows) |
| `1` | Configuration or workbook error |
| `2` | Transient backend/network failure; rows stay pending |
| `3` | Rejected rows with `--fail-on-rejected`; also mapping-report problems (unmatched/ambiguous/inactive/invalid/missing id) |
| `4` | Permanent backend rejection (authentication/configuration); rows stay pending |

### How "new records" are detected

The state file stores one entry per student/date/subject, keyed by a
fingerprint of `machineUserId + date + subjectId + status + sorted punches`
(plus the direction map when the export supplied directions; records without
directions keep the Phase 1/2 fingerprint).
A later export that adds punches has a different fingerprint, so it is sent and
updates the existing document. An unchanged export is skipped. The previous
entry for the same group is replaced, so the state file does not grow with
every punch.

Rows rejected as unknown/ambiguous/inactive are recorded as skipped so they do
not spam every run; use `--retry-skipped` after fixing the student or data.

If the backend is unreachable, groups are **not** marked processed. The next
run retries them. A successful upload followed by a lost response is safe too:
the backend's deterministic document id returns `duplicate` (or an idempotent
`updated`) on the retry.

### Reliable monitoring

- The watcher polls `(mtime, size)`, waits one settle interval, and re-checks
  before reading. A file that is still being written is left for the next tick.
- Opening a locked/partially written workbook (Excel, antivirus, network share)
  is retried with backoff inside a run, and then by the watcher with
  exponential backoff (capped at 60 seconds) while the change stays pending.
- A workbook that disappears briefly or is replaced (Excel often writes a new
  file and renames it) is detected by the changed signature and synced normally.
- The last synced signature advances only after a handled run. A crash or
  failed sync therefore retries the same file after restart.
- Authentication/configuration failures (exit `4`) stop watch mode instead of
  retrying forever.

---

## 6. Backend endpoint

`POST /call/syncAttendance` (existing callable-compatible envelope)

Headers:

```
Content-Type: application/json
X-Sync-Device-Id: <registered device id>
X-Sync-Key: <raw sync key>
```

Body (one aggregated record per student/date/subject):

```json
{
  "data": {
    "records": [
      {
        "rowId": "client-fingerprint",
        "machineUserId": "ESSL-1001",
        "studentName": "Aarav Sharma",
        "date": "2026-12-01",
        "status": "PRESENT",
        "inTime": "09:01",
        "outTime": "17:05",
        "punches": ["09:01", "12:30", "13:10", "17:05"],
        "punchDirections": { "09:01:00": "IN", "17:05:00": "OUT" },
        "subjectId": null
      }
    ]
  }
}
```

The backend sorts/de-duplicates `punches` and derives `checkInTime`/
`checkOutTime` from its ends. If `inTime`/`outTime` are supplied they must match
those ends. Responses include per-row outcomes (`synced`, `updated`,
`duplicate`, `manual_conflict`, `invalid`, `unknown_student`,
`ambiguous_student`, `inactive_student`, `error`) plus batch counts.

A row is written/updated only when the student resolves uniquely, is `ACTIVE`,
and the document is either absent or an Excel-synced record with a strict
punch superset. Manual records are reported as `manual_conflict` and left
untouched. `punchDirections` is optional, validated as described in §2A, and
stored only when supplied; an identical-punch upload whose directions differ
from the stored map updates just that metadata (§2A).

Read-only mapping preview (same device authentication, max 1000 ids, writes
nothing — no attendance, audit or student changes):

```
POST /call/previewSyncMapping   { "data": { "machineUserIds": ["ESSL-1001", ...] } }
```

Result entries carry `matched` (`field`: `deviceUserId` or `rollNumber`),
`unknown_student`, `ambiguous_student`, `inactive`, or `invalid`, plus a
summary of matched/unmatched/ambiguous/inactive/invalid counts.

Implementation:
`backend/server/src/attendanceSync.js`, wired in
`backend/server/src/handlers.js`.

---

## 7. Tests

### Python (no network, no Firebase)

```powershell
cd attendance-sync
python -m unittest discover -s tests -v
```

`tests/test_sync_attendance.py` covers Phase 1 behavior; `tests/test_phase2.py`
covers multi-punch aggregation (earliest/latest, repeated punches, missing
in/out, multiple students), locked/partially written/replaced workbooks,
watcher backoff, restart recovery, backend outage/recovery, idempotency after a
crash, and manual conflicts. `tests/test_phase3.py` covers the synthetic
adapter layouts (alternate aliases, `Punch Time`, combined `Punch Date Time`,
Excel serial/object values and text date-times, title/blank/repeated-header
rows), custom `--layout-file` aliases and their config errors, missing/invalid
machine ids, invalid dates/times/directions, ambiguous and conflicting punch
directions, Phase 1/2 fingerprint stability, the `--mapping-report` client
(classification, exit codes, no state/backend writes), and end-to-end
unknown/inactive/ambiguous handling plus manual-attendance protection with
directions. The fake backend is an in-process HTTP server with an in-memory
attendance store. Current totals: 64 Python tests.

### Backend processor (in-memory Firestore fake)

```powershell
cd backend/server
npm.cmd test
```

`tests/sync.test.js` tests the real processor: device auth, mapping by
`deviceUserId`/`rollNumber`, ambiguity, inactive students, invalid rows,
in-batch and cross-run duplicates, manual preservation, subjects, batch limits,
punch normalization, single-punch records, safe updates on a punch superset,
refusal to downgrade, and no updates to RFID/other machine records. Phase 3
adds: direction validation/normalization/storage (create, superset update,
direction-only update, replay dedupe, manual protection), cross-field
(`deviceUserId` vs another student's `rollNumber`) and duplicate-roll
ambiguity, and the read-only mapping preview (classification counts, ignored
duplicate inputs, invalid ids, input limits, device authentication). Current
totals: 42 backend tests (`sync.test.js`: 35).

### Genuine emulator end-to-end

The Phase 2 verification used the Firestore emulator with a portable JRE and
the seeded dummy data above. It ran the real server and the real Python program
against `http://127.0.0.1:8081`:

1. Synced `sample_punches.xlsx`, confirming one document per student with the
   full `punches` array and correct earliest/latest times.
2. Appended a later punch to the workbook, re-ran the sync, and confirmed the
   same document was updated (`updated`, no second document).
3. Replayed the same workbook with the state file removed and confirmed the
   backend returned duplicates without creating extra documents.
4. Confirmed an existing manual record was preserved and reported
   `manual_conflict`.
5. Confirmed an unavailable backend exited `2` without marking rows, then
   recovered on the next run.

Phase 3 verification against the emulator (synthetic workbooks only) added:

1. `--mapping-report` on the synthetic direction workbook: all ids matched
   (by `deviceUserId` and by the `rollNumber` fallback), exit `0`; on a
   workbook with an unknown and an inactive id, exit `3` with a correct
   matched/unmatched/inactive summary.
2. Synced the `--layout punches-direction` sample: documents stored the full
   `punches` array **and** `punchDirections` with seconds preserved.
3. Synced the `--layout title-rows` sample: title/blank/repeated-header rows
   tolerated; the pre-seeded manual record stayed untouched
   (`manual_conflict`).
4. Synced plain punches, then the same punches with a Direction column:
   the second run reported `updated` (direction-only) and stored
   `punchDirections` on the same document.
5. Synced a custom-alias workbook using `--layout-file sample_layout.json`.
6. Re-synced `sample_attendance.xlsx` with a fresh state file: duplicates and
   the manual conflict were reported, nothing was overwritten.

No production project was used.

Reproduce locally:

```powershell
# terminal 1 (backend)
$env:JAVA_HOME = "<jre 21+ folder>"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
cd backend
npx firebase-tools emulators:start --only firestore,auth --project demo-iti
```

```powershell
# terminal 2 (seed + server) - use a locally generated key
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
$env:FIREBASE_PROJECT_ID = "demo-iti"
$env:ITI_SYNC_DEVICE_ID = "essl-pc-demo"
$env:ITI_SYNC_KEY = "<generated key>"
node backend/server/tests/seed-sync-emulator.js

$env:PORT = "8081"
node backend/server/server.js
```

```powershell
# terminal 3 (sync)
cd attendance-sync
$env:ITI_BACKEND_URL = "http://127.0.0.1:8081"
$env:ITI_SYNC_DEVICE_ID = "essl-pc-demo"
$env:ITI_SYNC_KEY = "<same key>"
python sync_attendance.py --excel sample_punches.xlsx
python sync_attendance.py --excel sample_punches.xlsx   # nothing new
```

---

### Attendance reports (Excel, read-only)

`generate_attendance_reports.py` builds timestamped workbooks under
`attendance_reports/` from Firestore data via the backend
(`listStudents` roster + `getAttendanceReportData` range endpoint /
`getStudentAttendanceHistory`). Sign in as a PRINCIPAL for the full
institute, a TEACHER for only assigned trades/batches, or a STUDENT for
only their own records (enforced server-side):

```powershell
cd attendance-sync
python generate_attendance_reports.py --daily --date 2026-12-22
python generate_attendance_reports.py --monthly --month 12 --year 2026
python generate_attendance_reports.py --student-roll ITI2024001
python generate_attendance_reports.py --student-uid demoStuA0001 --from 2026-12-01 --to 2026-12-31
python generate_attendance_reports.py --daily --date 2026-12-22 --dry-run
```

- Daily workbook: `DailyAttendance` (records present that date),
  `Summary`, `MissingAttendance` (active students with **no** record —
  never counted as ABSENT), `TradeSummary`, `BatchSummary`, `README`.
- Monthly workbook: `MonthlySummary`, `StudentWiseSummary` (every roster
  student, zero-record students included), `TradeSummary`, `BatchSummary`,
  `README`.
- Individual workbook: `StudentProfile`, `AttendanceHistory`, `Summary`,
  `README` (historical snapshots preserved; inactive students included).
- Attendance Percentage = `(Present + 0.5 × Half Day) / Applicable Working
  Days × 100`, shared with the Admin/Teacher/Student dashboards and the
  individual exports. Applicable Working Days are the elapsed scheduled
  working days in the selected range (Sundays and 1st/3rd Saturdays excluded)
  minus applicable holidays (GLOBAL for every trade, TRADE only when the
  student's trade is listed). Late is not credited as present; missing days
  are never ABSENT but stay in the denominator as zero present days; future
  days and holidays outside the range are never counted; same-day duplicate
  records are aggregated once; a zero denominator yields 0.0%. `--dry-run`
  fetches and summarizes without creating any files. Report generation
  performs zero Firestore writes.

---

## 8. Known limitations

- **No real eSSL workbook has been tested.** All Phase 3 layouts are synthetic.
  A real export may differ in headers (use `--layout-file` to add aliases),
  date order (numeric dates are assumed day-first), direction tokens or codes,
  extra title/footer/subtotal rows, sheet choice, or file format; each must be
  confirmed against a genuine machine export before production use.
- Supported dates: ISO `YYYY-MM-DD`, `DD-MM-YYYY`, `DD/MM/YYYY`, `YYYY/MM/DD`,
  `DD.MM.YYYY`, `YYYYMMDD`, `DD Mon YYYY` and variants, Excel serial dates and
  Excel date/time cells. Times: `HH:MM[:SS]`, dotted `HH.MM[.SS]`, 12-hour
  AM/PM, `time`/`datetime` cells and Excel fractional-day times. US
  `MM/DD/YYYY` and two-digit years are **not** distinguished/supported.
- Direction is preserved only when an export explicitly supplies accepted
  IN/OUT tokens next to a single timestamp; numeric codes are rejected rather
  than guessed, and a later direction-less superset upload does not clear
  previously stored `punchDirections`. Without supplied direction the earliest
  punch is the check-in and the latest the check-out, so a day with only a
  departure punch is stored as a single check-in; night shifts crossing
  midnight are not supported (punches after midnight belong to the next date's
  group, and a combined date+time cell must agree with any explicit date).
- There is no automatic `LATE`/`HALF_DAY` policy; an explicit `Status` column
  is used, otherwise `PRESENT`. That policy needs the college's shift timings.
- One record per student per day (subjects are not part of the daily
  attendance model; any subject column in an export is ignored for
  identity and storage).
- Updates only append punches (strict superset). A correction that removes or
  changes an existing punch is ignored and needs an administrator.
- There is no device-registration UI yet; the sync device document is created
  manually. Key rotation is manual: create a new key, update `.env`, update
  `deviceKeyHash`.
- File watching is polling, not a filesystem event hook. This is deliberate: it
  works on Windows file shares and is simple to operate.
- No real machine/internet deployment was performed. Nothing was pushed,
  deployed or written to production Firestore.
