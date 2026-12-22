# Phase 12B — Task 5 Report: Isolated End-to-End Testing

Project: ITI Attendance Management System
Project root: `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
Branch/HEAD: `main` @ `10ff0a0` (unchanged)
Date: 2026-12-22
Status: **PARTIAL** (API-level E2E fully verified against emulators; browser UI leg not executed — no browser automation available in this environment)

No application code was modified in this task. Test scripts lived outside the repo (TEMP) and no production resource was read or written.

## 1. Environment isolation evidence

- Firebase CLI 16.0.1 and Java 25 present; Firestore emulator jar already cached (no downloads/installs performed).
- Emulators started explicitly isolated: `firebase emulators:start --only auth,firestore --project demo-iti` from `backend/` (ports Auth 9099, Firestore 8080, hub 4400). The CLI itself reported: *"Detected demo project ID \"demo-iti\", emulated services will use a demo configuration and attempts to access non-emulated services for this project will fail."*
- Backend (`backend/server/src/admin.js:19-27`) enters emulator mode only when `FIREBASE_AUTH_EMULATOR_HOST`/`FIRESTORE_EMULATOR_HOST` are set; the test backend process was launched with both hosts set to 127.0.0.1 **and** `FIREBASE_PROJECT_ID=demo-iti` explicitly, so no code path could target production `iti-attendance-system-dd901`. Backend `GET /health` returned `{"status":"ok","checks":{"firestore":"reachable"}}` against the emulator.
- Frontend emulator config inspected (`frontend/src/firebase/config.js:12,32-33`): emulators only in Vite DEV mode; default emulator project id is the production id unless `VITE_FIREBASE_EMULATOR_PROJECT_ID=demo-iti` is set — relevant only to browser runs (see §13).
- Emulator-enforced rules evidence: unauthenticated Firestore REST reads during testing returned **403** (the emulator loads `backend/firestore.rules`, deny-by-default), confirming the test database was rules-governed and isolated. Inspection/cleanup therefore used the Admin SDK (rules-bypassing, emulator-only) — see §10.

## 2. Student creation E2E result (API-level, via real backend + emulators)

- Test admin bootstrapped in-emulator (Login ID `ADMIN001@LMIT`, approved initial password) and signed in via Auth emulator (HTTP 200).
- `createTrade` (ELEC) → 200.
- `createStudent` (roll 9911, trade ELEC, manual test email/phone, password omitted so the backend default applies) → 200; returned Login ID `9911ELEC@LMIT` (expected format ✅) and the backend initial-password field matched the approved student initial password (value not printed here).
- Auth emulator: student account exists; sign-in with Login-ID-resolved email + correct initial password → 200, same UID.
- Backend access as student: `getStudent` (own record) → 200.

## 3. Teacher creation E2E result (API-level)

- `createTeacher` (trade ELEC, joiningDate 2026-06-15, manual test email/phone) → 200; returned Login ID `ELEC15062026@LMIT` — DDMMYYYY ordering verified end-to-end (form/storage canonical date → backend compact derivation) ✅; backend initial-password field matched the approved teacher initial password.
- Auth emulator: teacher account exists; sign-in → 200, same UID.
- Backend access as teacher: `listHolidays` → 200.

## 4. Firebase Auth verification

✅ Auth account created for admin/student/teacher inside the emulator only; correct-password sign-ins succeed for all three roles; wrong password rejected (HTTP 400); disabled (inactive) student sign-in rejected (HTTP 400).

## 5. Firestore profile verification (Admin SDK read, emulator)

- `Students/{studentUid}` exists; fields: `createdAt,email,isActive,loginId,name,phone,rollNumber,tradeId,updatedAt`; `loginId` = `9911ELEC@LMIT`; **no `password` field, no `uid` field**. (`isActive` read as false at verification time because the inactive-account check in §9 disabled the test student before this read — creation-time ACTIVE behaviour is covered by code/unit tests.)
- `Teachers/{teacherUid}` exists; fields: `createdAt,email,isActive,loginId,name,phone,tradeId,updatedAt`; `loginId` = `ELEC15062026@LMIT`; no `password`/`uid` fields.
- Profile document IDs equal the Firebase Auth UIDs in both cases ✅.

## 6. Registry mapping verification

- `login_id_registry/9911ELEC@LMIT` = keys exactly `{accountUid, createdAt, role}`; `accountUid` equals the student Auth UID; role `STUDENT` ✅.
- `login_id_registry/ELEC15062026@LMIT`: `accountUid` equals the teacher Auth UID; role `TEACHER` ✅.
- No plaintext password fields in profile or registry documents; nothing password-like was logged (test scripts printed only booleans/statuses/identifiers).

## 7. Login ID authentication results

- `verifyLoginId` (unauthenticated, backend) resolves student and teacher Login IDs to the correct UID/role/email ✅.
- Frontend-supplied role spoof (`role:"ADMIN"` in payload) ignored — backend returned the profile role `STUDENT` ✅.
- Unknown Login ID → 404 rejection ✅.
- Correct Login ID + password sign-in succeeds (student and teacher) ✅; incorrect password → 400 ✅.
- Logout: client-side `signOut` behaviour is unchanged application code (Task 2); no browser session was available to click through — see §13. Backend token paths were exercised with fresh Auth-emulator tokens throughout.

## 8. Student-without-Trade policy verification

- Direct `createStudent` without a trade → backend 400 (`Trade is required…`), ✅.
- No Auth account created for that email (sign-in attempt rejected) ✅.
- No registry entry exists for the would-be identifier (Admin SDK re-check after the rules-403 REST attempt: absent) ✅.
- Once a trade is assigned, the approved `{RollNumber}{Trade}@LMIT` generation + registry workflow applies (verified in §2 for assigned creation; legacy bulk/sync unassigned behaviour was not modified and remains as designed).

## 9. Negative authentication tests

- Incorrect password → rejected (400) ✅
- Unknown Login ID → rejected (404) ✅
- Inactive account: `enableDisableUser` INACTIVE → 200; subsequent `verifyLoginId` → 412 (failed-precondition) ✅; Auth sign-in → 400 ✅
- Conflicting registry mapping: a test-only registry doc with mismatched role/account was written via Admin SDK (initial unauthenticated-REST attempt correctly 403'd under rules) → backend `verifyLoginId` rejected with 412 FAILED_PRECONDITION ✅; test doc removed in cleanup.
- Missing registry entry is the unknown-Login-ID case (404) ✅.

## 10. Test data cleanup status

Scoped cleanup of **only this task's emulator data**, via Admin SDK — all verified absent afterwards:
- Firestore: test `Students/{uid}`, `Teachers/{uid}`, `Trades/ELEC`, both `login_id_registry` entries, the conflict test doc, and both `phone_index` reservations — deleted ✅.
- Auth emulator: test admin, student, and teacher users deleted via Admin SDK `deleteUser` ✅.
- No pre-existing emulator data was reset/cleared (emulator dataset was fresh in-memory for this run; nothing persisted to import).
- Backend and emulator processes were stopped after testing; no listeners remain on 18081/9099/8080/4400.

## 11. Screenshots / evidence artifacts

No screenshots: no browser automation exists in this environment, so the website UI leg (forms, credential dialogs, dashboard rendering) could not be driven or captured. Evidence instead: emulator hub readiness output, backend `/health` response, bootstrap output (UID/Login ID only), and the two scripted checklists (37 backend/API checks + 15 Admin-SDK verification checks) — all checks passed except the noted method artifacts (unauthenticated REST 403s under rules, superseded by Admin SDK reads; post-disable `isActive` read).

## 12. Existing tests and build (Step 8)

- Relevant backend suites (`profilePhone`, `credentials`, `teacherLoginId`, `loginIdVerify`, `adminBootstrap`): **81/81 pass**.
- Relevant frontend suites (`creationWorkflow`, `loginIdSuffix`): **12/12 pass**.
- Frontend production build: **success** (`✓ built in 13.66s`).
- (Full suites were 222/222 backend and 113/113 frontend in Task 4; no application code changed since.)

## 13. Blockers and limitations

1. **Browser workflow unverified (main gap):** no browser/UI automation tooling is available here, so form submission, credential-dialog rendering/copy, and dashboard navigation were not exercised in a real browser. All steps behind the UI (backend callables, Auth emulator, Firestore emulator, Login ID resolution, sign-in) were verified at API level with the production backend code.
2. Frontend emulator project default: a future browser run must set `VITE_FIREBASE_EMULATOR_PROJECT_ID=demo-iti` (and DEV mode + `VITE_FIREBASE_USE_EMULATORS=true`, backend URL unset/pointing at the local backend) — the config default is the production project id (`config.js:32-33`).
3. Initial-password values were compared programmatically (booleans only) and are not reproduced in this report.
4. Logout was not click-verified (no browser); it remains the pre-existing client `signOut` path from Task 2.

## 14. Git state before and after

- Before: branch `main`, HEAD `10ff0a0`, staged: none; 54 short-status entries.
- After: branch/HEAD unchanged; staged: none; 54 entries (this report adds one untracked file; emulator debug log/build output produced no tracked changes). No application files modified.

## 15. Final status

**PARTIAL** — Isolated end-to-end verification **passed** for the complete backend-mediated workflow (Website-equivalent API calls → trusted backend → Auth emulator → Firestore emulator profiles → `login_id_registry` `accountUid` mapping → Login ID authentication, including negative cases and scoped cleanup), with production isolation proven (demo project, emulator hosts forced, rules enforced). It is not a full PASS solely because the browser UI leg could not be executed in this environment (§13.1).
