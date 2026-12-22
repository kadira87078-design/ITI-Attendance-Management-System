# Phase 9 — Complete Integration Testing Report

## 1. Confirmed project path
`C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project` — frontend `frontend/`, authoritative backend `backend/server/` (Express), legacy `backend/functions/` untouched and never deployed.

## 2. Local environment & emulator configuration
- Emulators (firebase-tools 16.0.1): Auth 9099, Firestore 8080, Storage 9199, project **`demo-iti` only** (`firebase emulators:start --only auth,firestore,storage --project demo-iti` from `backend/`). No production credentials anywhere; Admin SDK initialized with emulator hosts only (`admin.js` emulator mode).
- Express backend: `node backend/server/server.js` with `FIRESTORE_EMULATOR_HOST/FIREBASE_AUTH_EMULATOR_HOST` set, `FIREBASE_PROJECT_ID=demo-iti`, port 8081. Health endpoint verified `status: ok` against emulator.
- No Functions emulator (locked architecture: Express is canonical; `backend/firebase.json` functions block was removed in Phase 8). Frontend callable transport (`/call/:name` + Bearer token) exercised directly — this is the same transport the React app uses when `BACKEND_API_URL` is set.

## 3. Backend/frontend connectivity
Backend health OK; all callable flows below ran frontend-SDK → Express → emulator end-to-end (same code paths the UI invokes: `callFunction`, Auth sign-in, Firestore/Storage SDKs). **No browser/UI automation was available in this environment** (no Playwright/Puppeteer); UI-level verification is limited to the production build succeeding and unit tests — see §9.

## 4. Authentication results (emulator, temporary accounts)
- Admin login ✓; Principal provisioned by admin + login ✓; Teacher login ✓; Student login with initial password `student` ✓.
- Invalid password rejected ✓. Inactive (disabled via `enableDisableUser`) student sign-in rejected ✓.
- Login ID resolution: `resolveUsername("1001ELEC@LMIT")` → student email ✓ (registry lookup server-side, Phase 8 bootstrap registry verified).
- Logout/signOut exercised between role switches throughout ✓.

## 5. Provisioning results
- Bootstrap (emulator-only credentials, `backend/server/scripts/bootstrap-admin.cjs`): first run created `admins/{uid}` + registry + ADMIN claim; **second run refused** ("An ADMIN account already exists") with no changes ✓. Never run against production.
- Principal creation: `Principals/{uid}` approved fields only (`mustChangePassword:true`, `isActive:true`, no `password`/`role` fields stored) + registry `accountUid` ✓.
- Teacher creation + separate trade assignment (`assignTeacherToTrade`, existing workflow) ✓. Student creation (ADMIN token; **Principal denied by existing authorization** — verified, by design) ✓: `Students/{authUid}` approved fields, `loginId=1001ELEC@LMIT`, registry `accountUid` ✓.
- Duplicate roll/Login ID rejected ✓.

## 6. Attendance results
- Teacher (assigned ELEC via `teacher_assignments`) marks attendance ✓; cross-trade marking denied/skipped ✓.
- Document verified: `attendance_records/{authUid}_2026-01-05` with **exactly** `{studentId, date, inTime, outTime, status}` ✓.
- Duplicate punch prevented (second mark skipped) ✓. Student history (`getStudentAttendanceHistory`) returns only own records ✓. Inactive student sign-in rejected (§4) ✓.
- RFID/machine sync: covered by unit suite (`sync.test.js` 56/56, incl. device auth, duplicate and superset rules) — not re-run against emulator hardware flow this phase (no device simulator wired; honest gap).

## 7. Holiday results
- Principal creates GLOBAL (`2026-01-01_NEW_YEAR`) and TRADE (`tradeIds:['ELEC']`) holidays ✓; duplicate rejected ✓.
- Teacher `listHolidays` sees global + own-trade ✓; cross-trade direct-read denial verified in Phase 6 emulator rules suite and not contradicted here.
- Student submits request → Principal approves → `Holidays/{date}_FESTIVAL` created in-transaction with `scope:TRADE, tradeIds:['ELEC'], createdBy=principal UID` ✓.
- Student `createHoliday` denied ✓; unauthenticated/client writes remain rules-denied (Phase 6 evidence).

## 8. Storage & security results
- Storage: owner upload to `users/{teacherUid}/profilePictures/pic.txt` **succeeded** ✓; write to `reports/secret.txt` denied ✓; cross-user profile-picture write denied ✓. (Initial `storage/unknown` failures traced to passing a metadata object to `uploadString` in the test harness — bisected with standalone probes; without metadata upload works. App code contains no storage uploads, so no app bug.)
- Firestore rules: Phase 6 live emulator suite (17/17: cross-trade, inactive, isolation, client-write denials) stands; this phase's flows additionally exercised rules via SDK reads/writes (own vs other attendance/profile denied where applicable in earlier run).
- Session handling: repeated sign-out/sign-in across roles in one script with no cross-role leakage ✓.

## 9. Browser/UI results
Production build succeeds (§11); frontend unit tests pass. **No actual browser/UI automation was performed** (tooling unavailable) — login/dashboard/management screens were verified only through the identical API/SDK paths the UI calls, plus static test assertions on component wiring. UI-level E2E remains a gap.

## 10. Bugs fixed during Phase 9
1. **Login placeholder suffix wrong:** Phase 6 changed placeholder to `@LMTI`; backend actually generates `@LMIT` (verified in code + live registry). Corrected `Login.jsx` placeholder to `9601ELEC@LMIT`.
2. Test-harness issues only (not app bugs): student creation attempted with Principal token (denied by design — switched to Admin), holiday request dates in the past relative to system clock, storage `uploadString` metadata triggering emulator `storage/unknown`, stale server process across emulator restarts. No application code changes were needed beyond the placeholder.

## 11. Complete test summary
| Suite | Result |
|---|---|
| Backend unit/integration (fake-DB) | **199 pass / 0 fail** |
| Frontend unit tests | **101 pass / 0 fail** |
| Frontend production build | **succeeds** |
| Emulator integration script (this phase) | **34 pass / 0 fail** (auth, provisioning, registry, attendance, holidays, request approval, storage, inactive, duplicate checks) |
| Bootstrap scripts (emulator) | create ✓, duplicate refusal ✓ |
| Phase 6 emulator rules suite | 17/17 (prior evidence) |

## 12. Remaining gaps
- No browser/UI automation (login page, dashboards, forms) — API-level only.
- RFID/machine hardware flow tested at unit level only, not against emulator-connected device flow.
- Functions-emulator path intentionally absent (locked architecture).
- Legacy profile update fields and excluded collections remain by Phase 8 decision (documented, not failures).

## 13. Phase 10 recommendations
1. Add a browser E2E harness (Playwright) against emulator + Express, keeping demo-project isolation.
2. Emulator-backed device/RFID sync scenario (seeded `device_registrations`, exercise `syncAttendance` callable end-to-end).
3. Run bootstrap scripts' emulator scenario in CI (create + duplicate-refusal) as a regression gate.
4. Decide per-field legacy profile cleanup (Phase 8 §6) only with reader migrations + tests.

## 14. Confirmation
Production was **untouched**: all integration ran on the `demo-iti` emulator project with temporary accounts; no production credentials used; no production bootstrap scripts executed; **nothing deployed**. Temporary test scripts were removed after the run; emulators and the Express test server were stopped.
