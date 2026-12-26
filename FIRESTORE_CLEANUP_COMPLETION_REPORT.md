# Firestore Cleanup — Completion Report (26 Dec 2026)

Commits: `fc1ae63` (cleanup + strict phone + rules), `490c501` (rules path-interpolation fix, already deployed).
Backup: `pre_cleanup_backup_20261226-105018.json` (Temp/opencode) — Students 21, Teachers 4, Holidays 3, attendance_records 58, verified by reload before any write.

## COMPLETED
- **Code**: `Students.batchId`/`Students.username` and `Teachers.username` removed (backend provisioning/updates/import/serializers/sync, frontend services/pages/profile/notifications/import, Python master-sync/generator/student-Excel columns). Login ID auth unchanged. Dormant `batches` CRUD retained (empty collection); Python report code keeps only tolerant `.get("batchId")` reads.
- **Strict phone (all roles)**: exactly 10 digits only, no formatting conversion/truncation. Frontend + backend reject with `Incorrect mobile number. Enter a valid 10-digit mobile number.` Backend validates before any `phone_index` reservation/write (HTTP 400 path). Legacy lenient digit-extraction retained only for releasing/comparing pre-existing reservations.
- **Security rules deployed**: unauthenticated `Students/{id}` read verified denied (HTTP 403, was 200). Student self-read, admin/principal list, teacher via `teacher_assignments/trade_{uid}_{tradeId}` preserved; `profileActive()` fallback path repaired; Trades reads require `isActive()`.
- **Data cleanup (exact IDs, post-backup)**: deleted Holidays `2026-12-15_LIVE_TEST_GLOBAL_REMOVE_AFTER_VERIFICATION`, `2026-12-16_LIVE_TEST_PP_ONLY_REMOVE_AFTER_VERIFICATION`; deleted exactly 5 orphan attendance docs (`oW6UTdIP…_2026-12-21`, `pKGvgvpb…_2026-12-18/21/22/23`). Stripped `batchId`/`username` fields from 25 docs (21 Students + 4 Teachers).
- **Deployed**: Render backend (push-triggered; `listStudentsUsingSync` 200, no `batchId`/`username` emitted, Unique IDs 1–21 intact, 21 distinct), Firestore rules, Firebase Hosting (live asset `index-KZ3UVycG.js` contains strict-phone message).
- **Live final counts**: Students 21 (batchIdDocs=0, usernameDocs=0), Teachers 4 (0/0), Holidays 1 (only `2026-12-25_STUDENT_HOLIDAY_REQUEST_FOR_CHRISTMAS`), attendance_records 53 (58−5), login_id_registry 31, phone_index 30, teacher_assignments 4 — preserved collections untouched.
- **Tests**: backend targeted suites green (`profilePhone`, `sync`, `teacherLoginId`, `credentials`, `declaredHolidays`, `loginIdVerify`, `loginIdBackfill`, `studentUniqueId`); frontend 161/161; Python 134/135 (only pre-existing unrelated `test_sync_state` failure). Test expectations updated only where the approved spec changed behavior (strict phone, Batch/username removal, shifted Excel columns).

## FAILED / NOT VERIFIED LIVE
- Live invalid-phone HTTP 400 probe: `previewStudentMasterSync` is outside the sync-device scope (returned 403 device-not-authorized before row validation). Backend rejection is covered by unit tests and the pre-reservation validation path; no live 400 was observed.
- Authenticated browser role/viewport checks from earlier tasks were not re-run; Admin full sign-in password was not re-verified in this task (Stage‑1 Login ID resolution previously verified).

## NOT APPLICABLE
- No new collections/packages; `backend/functions/` untouched; preserved schemas (`Holidays`, `Principals`, `Trades`, `attendance_records`, `holiday_requests`) except the approved deletions above.

## REQUIRES FURTHER APPROVAL (reviewed, not removed)
- `Teachers.joiningYear` — **KEEP** (informational/display; harmless).
- `phoneNormalized` (Teachers/admins) — **MODIFY direction**: keep for new strict writes (now identical to `phone`); do not backfill legacy values in this task.
- `Principals.mustChangePassword` — **KEEP** (active security flag).
- `admins.uid` — **MODIFY/remove candidate**: duplicates doc ID; remove only after confirming no reader depends on it.
- `audit_logs.targetType` — **KEEP** (audit semantics).
- Firestore indexes — **KEEP** (no evidence of unused indexes; verify query usage before any removal).
- Empty legacy collections — **REQUIRES APPROVAL**: do not delete until reader search confirms dormancy.
- Also preserved per task scope, pending separate decision: 3 orphan `login_id_registry` entries, 2 orphan `phone_index` entries, expired `adminPasswordResetOtps` docs, Abdul Kadir stale registry `01AI@LMIT`.

## Existing invalid phone numbers (reported only — NOT modified)
- Students: 20× 10-digit, 1× 11-digit.
- Teachers: 1× 10-digit, 1× 11-digit, 2× 12-digit.
These legacy numbers remain as stored; new writes must be exactly 10 digits.
