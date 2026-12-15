# Firestore Data Structure Verification — Read-Only Audit

- Project: ITI Attendance Management System
- Project path: `C:\Users\ADMIN\Documents\ITI-Attendance-Management-System-Git`
- Emulator project audited: `demo-iti` (Firestore 127.0.0.1:8080, Auth 127.0.0.1:9099)
- Date: 2026-12-15
- Mode: **read-only** — no documents created, updated, or deleted; no code, rules, or indexes changed.

## A. Executive Summary

The approved daily model (`{studentUid}_{date}`, one record per student per day, no subjects) is
implemented consistently across all seven modules and verified in live Emulator data: **no duplicate
(student, date) pairs, no orphaned attendance, no invalid statuses/times, no duplicate rolls or
device IDs**. Findings are demo-data artifacts of the current Emulator instance (legacy/manual test
documents predating the Phase 1 standardization, and seeded students created bypassing provisioning)
plus two documented design notes (student self-edit name drift via direct Firestore writes; rules
test suites self-skip). **No FAIL-severity findings.** Overall: **PASS with WARNINGs** below.

## B. Student Master Audit

Counts: **6 students, 4 users profiles, 1 teacher, 1 teacher assignment, 2 trades, 2 batches.**

| Check | Result |
|---|---|
| Roll number uniqueness (uppercased) | ✅ PASS — no duplicates |
| Device User ID uniqueness | ✅ PASS — no duplicates |
| UID field == document id | ✅ PASS (all 6) |
| Status values | ✅ PASS — ACTIVE ×4 (incl. TESTSYNC1), INACTIVE ×2 (demoStuInactive4, TESTM1) |
| Trade/Batch references | ⚠️ WARNING — `demoStuC0003` and `demoStuInactive4` have **no tradeId/batchId** (created by targeted demo seeding that bypassed provisioning validation; provisioned students always have both). Their batch/trade-less records also lack trade snapshots (see §C) |
| Users-profile consistency | ⚠️ WARNING — the 4 originally seeded demo students have **no `users` profile and no Auth account** (seed bypass). The 2 provisioned students (TESTM1, TESTSYNC1) are fully consistent: profile role/status match, Auth exists, disabled state matches INACTIVE |
| Principal/Teacher profiles | ✅ PASS — `principalE2E1` (PRINCIPAL), `teacherE2E1` (TEACHER + RACS assignment) exist as test accounts |
| Inactive retention | ⚠️ NOT VERIFIED by data (0 attendance records belong to inactive students in this instance); verified by code/tests — deactivation updates status/Auth only, sync rejects new attendance for inactive students, nothing deletes history |

## C. Attendance Audit

Count: **11 records** — PRESENT 9, ABSENT 1, LATE 1. Sources: MACHINE 10, source-less (manual seed) 1.

| Check | Result |
|---|---|
| Document ID = `{studentUid}_{date}` | ⚠️ 10/11 PASS; 1 legacy exception `demoStuA0001_2026-12-21_GENERAL` (pre-Phase-1 Postman dummy) |
| One record per student per date | ✅ PASS — zero duplicate groups |
| Orphans (studentUid not in students) | ✅ PASS — none |
| Date format `YYYY-MM-DD` | ✅ PASS — all valid |
| In/Out formats | ✅ PASS — `HH:MM:SS` or null/absent; no invented defaults in current writers (Phase 1 removed the `08:00:00` default) |
| Status set | ✅ PASS — only PRESENT/ABSENT/LATE present; HALF_DAY supported by validators |
| ABSENT purity | ✅ PASS — no ABSENT record carries punches/times |
| Snapshots | ⚠️ WARNING — legacy GENERAL doc lacks roll/trade/batch; the manually seeded test doc lacks name/roll/trade/batch; Kabir’s 3 records lack tradeId because his student doc has none. All Phase-1+ sync-created records carry complete snapshots |
| Subject-wise duplicates | ✅ PASS — none; `subjectId` is `null` on current-schema records |

## D. Duplicate and Orphan Audit

| Finding | Document ID | Reason |
|---|---|---|
| Legacy identity | `demoStuA0001_2026-12-21_GENERAL` | Pre-Phase-1 ID scheme; **not** a duplicate — no `{uid}_2026-12-21` daily doc exists alongside it, and the sync writer’s legacy fallback plans updates against it in place |
| Duplicate (student,date) groups | — | **None** |
| Orphaned attendance | — | **None** |
| Missing student UID / inconsistent dates | — | **None** |

No records were merged or deleted (per instructions).

## E. Attendance Source Audit

| Source path | Verification |
|---|---|
| Manual (`processAttendance`, server + TS) | ✅ Code + unit tests: deterministic daily ID, atomic `create`, snapshots, `source:"MANUAL"`, null times, audit — **verified through tests** |
| RFID (`processMachineAttendance`, `receiveRfidEvent`) | ✅ Code + unit tests: deterministic ID, duplicate pre-check, snapshots, actual scan time or null — **verified through tests**; no live RFID device exists in this environment |
| Excel sync (`syncAttendance`) | ✅ **Verified live + tests**: manual docs → `manual_conflict` preserved, RFID/other-source docs → `duplicate` (never overwritten), own `EXCEL_SYNC` docs → superset/direction-only updates only. RFID-conflict protection is therefore verified by unit test (`does not update RFID or other machine records`) plus code inspection — **not** by a live RFID-vs-Excel collision in the Emulator |
| Device sync (master) | ✅ Live: dedicated `STUDENT_MASTER_SYNC` purpose enforced (attendance device → 403) |

Source preservation: ✅ sync-created docs carry `source:"MACHINE"`, `ingestion:"EXCEL_SYNC"`, `deviceId`, `syncBatchId`, `markedBy`; manual docs carry `source:"MANUAL"` going forward (older docs may lack `source` — treated as manual by the sync planner).

## F. Security Rules Audit (`backend/firestore.rules`, read-only)

- **PRINCIPAL:** read all students/attendance/users; writes only via backend (Admin) — ✅ boundaries hold.
- **TEACHER:** attendance/student reads only via `teacher_assignments` trade/batch scope (per-document checks with `get()` on the student doc; missing student ⇒ deny, fail-closed) — ✅.
- **STUDENT:** own attendance only (`resource.data.studentUid == uid`), own student doc only, limited self-editable fields, cannot change role/status/trade — ✅.
- **Client writes:** `attendance_records` create/update/delete denied for all clients; `device_registrations` fully denied; `audit_logs` principal-read, client-write denied — ✅. Sync authorization is server-side device-key (hash-only storage, timing-safe compare).
- ⚠️ **WARNING (low):** a student may directly update `name` on both `students/{uid}` and `users/{uid}` (both allowlisted) — the two copies can drift if only one is written by a client. Backend provisioning/master-sync keep them consistent; recommended hardening is a future rules/backend decision, not changed here.
- ⚠️ Rules test suites (`students.rules.test.ts`, `batches.rules.test.ts`) **self-skip** without both emulator env vars and target the `dd901` namespace with write fixtures — **not executed** in this read-only audit (see §I). Rules were verified by inspection only.

## G. Index Audit (`backend/firestore.indexes.json`)

Existing attendance indexes: `(date)`, `(studentUid, date DESC)`, `(studentUid, date DESC, subjectId)`;
students: `(tradeId, batchId, status)`, `(rollNumber)`; users/audit-logs/device indexes as configured.

| Actual query | Supported? |
|---|---|
| Student by roll/device (equality) | ✅ single-field auto-indexes |
| `listStudents` trade/batch/status filters | ✅ composite `(tradeId, batchId, status)` exists |
| Daily report by `date ==` | ✅ `(date)` |
| Monthly/range `date >= / <=` (+ student scoping in memory) | ✅ `(date)` |
| Individual history `studentUid ==` (+ month filter in code) | ✅ `(studentUid, date)` |
| Trade/batch summaries | ✅ roster-side queries `(tradeId…)`, attendance joined in code — no attendance trade index needed since trade is not stored on attendance docs |

**Missing-index recommendations (future, only if query patterns change):** `(date, status)` if a server-side status-filtered daily query is ever added; `(tradeId, date)` on attendance only if trade is denormalized onto attendance docs. No current query requires them. **No index FAILs.**

## H. Cross-Module Consistency

| Module | UID / Roll | Date | Daily ID | Status set | Trade/Batch | Snapshots |
|---|---|---|---|---|---|---|
| Student Master Backend | ✅ | — | — | ✅ ACTIVE/INACTIVE/SUSPENDED | ✅ validated vs trades/batches | n/a |
| Student Master Generator | ✅ (UID guard column) | — | — | ✅ | ✅ codes via reference sheet | n/a |
| Student Master Sync | ✅ roll-keyed | — | — | ✅ + status propagation to users/Auth | ✅ batch∈trade enforced | attendance untouched |
| Daily Attendance Generator | ✅ roll from roster | ✅ single date | — | ✅ blank/PRESENT/ABSENT/LATE/HALF_DAY | ✅ from roster | n/a |
| Daily Attendance Sync | ✅ preview-mapped | ✅ | ✅ `{uid}_{date}` via backend | ✅ | ✅ roster cross-check when credentialed | backend snapshots |
| Individual Student Export | ✅ UID identity | ✅ | ✅ (reads daily docs) | ✅ + other statuses listed | ✅ record snapshots preferred | ✅ preserved |
| Daily/Monthly/Individual Reports | ✅ | ✅ | ✅ | ✅ HALF_DAY counted (½ weight, documented) | ✅ roster grouping + record snapshots in detail | ✅ |

One documented divergence remains in legacy data only: pre-Phase-1 documents (the `_GENERAL` dummy and the minimal manual seed doc) lack snapshot fields — handled everywhere by snapshot-with-master-fallback reads.

## I. Test Results (actually executed)

| Suite | Command | Result |
|---|---|---|
| Python (attendance-sync) | `python -m unittest discover -s tests` | **126 OK** |
| Backend server | `npm.cmd test` (backend/server) | **54 pass** |
| Frontend | `npm.cmd test` (frontend) | **37 pass** |
| Cloud Functions types | `npx tsc --noEmit` (backend/functions) | **clean** |
| Cloud Functions jest (attendanceValidation) | `npx jest tests/attendanceValidation.test.ts` | **14 pass** |
| Rules suites | `jest students.rules/batches.rules` | **SKIPPED** (self-skip without both emulator envs; they target `dd901` and write fixtures — not run during this read-only audit) |

## J. Database Integrity (before/after)

| Collection | Before | After |
|---|---|---|
| students | 6 | 6 |
| users | 4 | 4 |
| attendance_records | 11 | 11 |
| device_registrations | 2 | 2 |
| trades / batches | 2 / 2 | 2 / 2 |
| teachers / teacher_assignments | 1 / 1 | 1 / 1 |
| audit_logs | 13 | 13 |

Identical — the audit performed zero writes (REST GET reads only on the Emulator).

## K. Findings and Recommendations

**PASS:** daily identity & uniqueness in current data; roll/device uniqueness; status/time/date validity; ABSENT purity; orphan-free references; device-purpose separation; audit-log hygiene (no sensitive detail keys); index coverage for all current queries; cross-module consistency of the seven modules above.

**WARNING 1 — Legacy `_GENERAL` document** (`demoStuA0001_2026-12-21_GENERAL`, missing roll/trade/batch snapshots). *Impact:* none functionally (sync legacy fallback + date-based reads handle it; no duplicate exists). *Correction (future, with approval):* migrate its ID to `{uid}_{date}` and backfill snapshots, or leave as historical record.

**WARNING 2 — Seeded demo students bypass provisioning** (`demoStuC0003`, `demoStuInactive4` lack trade/batch; four seeded students lack `users` profiles/Auth accounts). *Impact:* demo-only (production provisioning always sets all of these atomically); those demo students cannot log in. *Correction:* seed via bulk import/provisioning instead of direct writes; or add trade/batch + profiles to the demo seed if login tests are needed.

**WARNING 3 — Student self-edit name drift** (rules allow `name` edits on both `students` and `users` independently). *Impact:* display-name divergence possible via direct client writes; backend paths keep them consistent. *Correction (future):* remove `name` from one allowlist or reconcile in backend update paths.

**WARNING 4 — Rules suites not executed.** *Impact:* rules verified by inspection + backend authorization tests only. *Correction:* run the rules suites in a dedicated session (they write `dd901` fixtures and need both emulator env vars).

**NOT VERIFIED:** live RFID-vs-Excel collision (unit-test + code evidence only — no RFID device in this environment); inactive students’ historical attendance retention by data (0 such records exist in this instance — code/tests verify nothing deletes history and deactivation only flips status/Auth disabled); TS Cloud Functions paths in a running functions emulator (backend server + unit tests cover the logic; `tsc` clean).

**FAIL:** none.

## L. Final Confirmation

- Only the **`demo-iti` Emulator** was accessed (Firestore 127.0.0.1:8080, Auth 127.0.0.1:9099); production Firebase was never contacted.
- The audit was **read-only**: no documents created, updated, or deleted; no code, rules, indexes, or project files modified (this report file is the sole artifact, under `attendance-sync/audit_reports/`).
- No deployment, commit, or GitHub push was performed by this audit.
